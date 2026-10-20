// Standalone Foundation contract test. Compile with Flexible.swift,
// DashboardForecastModels.swift and BusinessModels.swift; no app/session/network.
import Foundation
@main struct ForecastObservationContract {
    static func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }
    static func main() throws {
        let unknown = try decode(DashIndicator.self, #"{"annual_outcome":{"status":"unknown","complete":false,"actual":null,"target":null},"achievement":{"full_year":null,"current_quarter":null},"horizons":[{"key":"full_year","p25":null,"p50":120,"p75":null,"is_partial":true,"outcome_status":"unknown"}]}"#)
        precondition(unknown.annual_outcome?.isKnown == false)
        precondition(unknown.annual_outcome?.title == "全年资料待补齐")
        precondition(unknown.achievement?.full_year == nil)
        precondition(unknown.horizons?.first?.p25 == nil && unknown.horizons?.first?.p75 == nil)
        for status in ["achieved", "not_achieved"] {
            let outcome = try decode(DashAnnualOutcome.self, "{\"status\":\"\(status)\",\"complete\":true,\"actual\":\"0\",\"target\":0,\"gap\":0}")
            precondition(outcome.isKnown && outcome.actual == 0)
            precondition(outcome.title == (status == "achieved" ? "全年已达成" : "全年未达成"))
        }
        let invalid = try decode(DashAnnualOutcome.self, #"{"status":"achieved","complete":true,"actual":"NaN","target":true}"#)
        precondition(!invalid.isKnown && invalid.actual == nil && invalid.target == nil)
        let legacy = try decode(DashIndicator.self, #"{"name":"legacy","horizons":[{"p25":"1","p50":2,"p75":3}]}"#)
        precondition(legacy.annual_outcome == nil && legacy.horizons?.first?.p25 == 1)
        precondition(!DashPresentation.amount(12345, "万元").contains("万万"))
        precondition(DashPresentation.amount(12345, "元").contains("万元"))
        precondition(DashPresentation.amount(0, "万元").contains("0"))
        let achieved = try decode(DashIndicator.self, #"{"name":"GMV","unit":"万元","achievement":{"full_year":{"target":100,"actual_ytd":120,"prob_pct":100,"gap":-30,"state":"locked"}},"horizons":[{"key":"full_year","p50":150,"p25":140,"p75":160,"state":"locked"}]}"#)
        precondition(achieved.achievement?.full_year?.isLocked == true)
        precondition(achieved.horizon("full_year")?.p50 == 150)
        precondition(ForecastPresentation.stateText["locked"] == "已达成")
        precondition(ForecastPresentation.probabilityText(achieved.achievement?.full_year) == "目标已达成 · 预测继续更新")
        precondition(ForecastPresentation.intervalText(achieved.horizon("full_year"), unit: achieved.unit)?.contains("160") == true)
        let absent = try decode(AsoDashboard.self, #"{"mode":"range","summary":{"optimized_keywords":0},"trend":[],"keyword_changes":{"new_t1":["stale"],"has_data":false,"partial":false,"reason":"缺观测"}}"#)
        precondition(!absent.hasKeywordObservations && absent.keyword_changes?.canShowChanges == false)
        let zero = try decode(AsoDashboard.self, #"{"mode":"range","summary":{"optimized_keywords":1,"total_cost":0,"t3_keywords":0},"trend":[{"date":"2026-09-20","t3_keywords":0,"has_keyword_data":true}],"keyword_changes":{"has_data":true,"partial":true,"reason":"部分观测"}}"#)
        precondition(zero.hasKeywordObservations && zero.summary?.total_cost == 0)
        precondition(zero.keyword_changes?.partial == true)
        let old = try decode(AsoDashboard.self, #"{"summary":{"optimized_keywords":1},"keyword_changes":{"new_t1":["observed"]}}"#)
        precondition(old.hasKeywordObservations && old.keyword_changes?.canShowChanges == true)
        print("PASS: annual terminal/unknown/zero/legacy, finite nullable bands, amount units, ASO absent/observed-zero/partial/legacy")
    }
}
