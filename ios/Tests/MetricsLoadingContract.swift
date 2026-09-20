import Foundation
import Darwin

@main struct MetricsLoadingContract {
    @MainActor static func main() async {
        let vm = MetricsVM()
        vm.kpis = [KpiItem(id: 1)]
        API.kpiResult = { throw APIError.network(URLError(.timedOut)) }
        await vm.load()
        guard vm.kpis.map(\.id) == [1], vm.error != nil else {
            print("FAIL: a failed refresh erased successful KPI data or pretended to be empty")
            exit(1)
        }
        if CommandLine.arguments.contains("--old-probe") { return }
        API.kpiResult = { throw APIError(code: 403, message: "forbidden", httpStatus: 403, errorType: nil) }
        API.perfResult = { [PerformanceItem(id: 2)] }
        await vm.load()
        precondition(vm.kpis.isEmpty && vm.error != nil && vm.perfs.map(\.id) == [2])
        API.kpiResult = { [KpiItem(id: 3)] }
        API.perfResult = { [] }
        await vm.load()
        precondition(vm.error == nil && vm.kpis.map(\.id) == [3] && vm.perfs.isEmpty)
        vm.perfs = [PerformanceItem(id: 4)]
        API.perfResult = { throw APIError.network(URLError(.networkConnectionLost)) }
        await vm.load()
        precondition(vm.perfs.map(\.id) == [4] && vm.kpis.map(\.id) == [3] && vm.error != nil)
        API.perfResult = { [] }

        var gates: [CheckedContinuation<[KpiItem], Error>] = []
        API.kpiResult = { try await withCheckedThrowingContinuation { gates.append($0) } }
        let first = Task { await vm.load() }
        while gates.count < 1 { await Task.yield() }
        let second = Task { await vm.load() }
        while gates.count < 2 { await Task.yield() }
        gates[1].resume(returning: [KpiItem(id: 20)])
        await second.value
        gates[0].resume(returning: [KpiItem(id: 10)])
        await first.value
        precondition(vm.kpis.map(\.id) == [20] && !vm.loading)
        API.kpiResult = { [] }
        await vm.load()
        precondition(vm.kpis.isEmpty && vm.error == nil)
        precondition(APIError.network(URLError(.timedOut)).userFacingMessage?.contains("超时") == true)
        precondition(APIError.network(URLError(.notConnectedToInternet)).userFacingMessage?.contains("网络") == true)
        precondition(APIError(code: 500, message: "internal", httpStatus: 500, errorType: nil).userFacingMessage?.contains("服务") == true)
        precondition(CancellationError().userFacingMessage == nil)
        print("PASS: refresh preserves data, denial clears cache, partial success, retry, latest request, true empty and categorized errors")
    }
}
