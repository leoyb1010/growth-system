import Foundation
@main struct NavigationSelectionContract {
 static func main() {
  precondition(permittedTabSelection(.dashboard,visible:[.business,.profile]) == .business)
  precondition(permittedTabSelection(.business,visible:[.dashboard,.business,.profile]) == .business)
  precondition(permittedTabSelection(.projects,visible:[.profile]) == .profile)
  precondition(permittedTabSelection(.profile,visible:[]) == .profile)
  print("PASS: denied initial selection corrected, permitted selection preserved, revoked and empty fallback safe")
 }
}
