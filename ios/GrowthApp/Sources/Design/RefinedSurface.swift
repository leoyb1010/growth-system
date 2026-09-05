import SwiftUI

/// Presentation-only opt-in for the authorized native screens. Networking, state and actions stay in their existing views.
private struct RefinedSurface: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    func body(content: Content) -> some View {
        content
            .tint(Theme.accent)
            .listRowSeparatorTint(Theme.border)
            .transaction { transaction in
                if reduceMotion {
                    transaction.animation = nil
                    transaction.disablesAnimations = true
                }
            }
    }
}
extension View {
    func refinedSurface() -> some View { modifier(RefinedSurface()) }
}
