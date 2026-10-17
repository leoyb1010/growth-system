// Compile against the exact NotificationInboxVM source prefix (Foundation/Observation),
// actual NotificationModels + Flexible, and local rejecting API stubs. No network.
import Foundation
@main struct NotificationInboxContract {
 @MainActor static func main() async throws {
  func item(_ id:Int) throws -> AppNotification { try JSONDecoder().decode(AppNotification.self,from:Data("{\"id\":\(id),\"title\":\"synthetic\"}".utf8)) }
  let one=try item(1),two=try item(2)
  var shouldFail=true;var writes=0
  let vm=NotificationInboxVM(fetch:{_ in [one]},markOne:{_ in writes += 1;if shouldFail {throw SyntheticFailure.network}},markAll:{if shouldFail {throw SyntheticFailure.network}})
  await vm.load();await vm.markRead(one)
  precondition(vm.items[0].isUnread && vm.errorText != nil)
  shouldFail=false;await vm.markRead(one);precondition(!vm.items[0].isUnread && writes==2)
  var continuations:[CheckedContinuation<[AppNotification],Error>]=[]
  let ordered=NotificationInboxVM(fetch:{_ in try await withCheckedThrowingContinuation { continuations.append($0) }})
  let first=Task { await ordered.load() };while continuations.count<1 {await Task.yield()}
  ordered.unreadOnly=true
  let second=Task { await ordered.load() };while continuations.count<2 {await Task.yield()}
  continuations[1].resume(returning:[two]);await second.value
  continuations[0].resume(returning:[one]);await first.value
  precondition(ordered.items.map(\.id)==[2] && !ordered.loading)
  let denied=NotificationInboxVM(fetch:{_ in throw SyntheticFailure.forbidden});denied.items=[one];await denied.load();precondition(denied.items.isEmpty && denied.errorText != nil)
  var gate:CheckedContinuation<Void,Error>?;var count=0
  let serial=NotificationInboxVM(markOne:{_ in count += 1;try await withCheckedThrowingContinuation {gate=$0}})
  serial.items=[one]
  let writing=Task { await serial.markRead(one) };while gate==nil {await Task.yield()}
  await serial.markRead(one);await serial.markAllRead();precondition(count==1 && serial.items[0].isUnread)
  gate?.resume();await writing.value;precondition(!serial.items[0].isUnread && serial.markingIDs.isEmpty)
  var allCount=0;var allGate:CheckedContinuation<Void,Error>?
  let all=NotificationInboxVM(markAll:{allCount += 1;try await withCheckedThrowingContinuation {allGate=$0}});all.items=[one]
  let writeAll=Task {await all.markAllRead()};while allGate==nil {await Task.yield()}
  await all.markAllRead();await all.markRead(one);precondition(allCount==1)
  all.items.append(two);allGate?.resume();await writeAll.value
  precondition(!all.items[0].isUnread && all.items[1].isUnread)
  let failAll=NotificationInboxVM(markAll:{throw SyntheticFailure.network});failAll.items=[one];await failAll.markAllRead();precondition(failAll.items[0].isUnread && failAll.errorText != nil && !failAll.markingAll)
  var pendingWrite:CheckedContinuation<Void,Error>?
  var reads:[CheckedContinuation<[AppNotification],Error>]=[]
  let changing=NotificationInboxVM(fetch:{_ in try await withCheckedThrowingContinuation { reads.append($0) }},markOne:{_ in try await withCheckedThrowingContinuation { pendingWrite=$0 }})
  changing.items=[one,two]
  let mark=Task {await changing.markRead(one)};while pendingWrite==nil {await Task.yield()}
  changing.unreadOnly=true
  let oldRead=Task {await changing.load()};while reads.count<1 {await Task.yield()}
  pendingWrite?.resume();while reads.count<2 {await Task.yield()}
  reads[1].resume(returning:[two]);await mark.value
  reads[0].resume(returning:[one,two]);await oldRead.value
  precondition(changing.items.map(\.id)==[2] && !changing.loading)
  print("PASS: server-first reads, failure retry, generation ordering, permission clearing, one/all exclusion, new arrivals preserved")
 }
}
