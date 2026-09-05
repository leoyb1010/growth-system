// Explicit design dimensions; old routes keep their old contract.
function shellDimensions(refined, width) {
  return { topbar: refined ? (width < 360 ? 88 : 48) : 42, rail: refined && width >= 1280 ? 208 : 186 };
}
module.exports = { shellDimensions };
