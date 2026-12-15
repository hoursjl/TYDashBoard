const ASSET_ID = /^[a-f0-9]{64}$/;
const COLORS = /^#[a-f0-9]{6}$/i;
const THEME_IDS = new Set(["cloud", "apricot", "violet", "night"]);
const FONT_NAMES = new Set(["Microsoft YaHei UI", "Microsoft YaHei", "SimSun", "SimHei", "DengXian", "KaiTi", "Segoe UI"]);

function normalizeRich(value) {
  if (!Array.isArray(value?.lines)) return undefined;
  let remaining = 250_000;
  let images = 0;
  const lines = value.lines.slice(0, 2000).map((line) => {
    const runs = [];
    for (const run of Array.isArray(line?.runs) ? line.runs.slice(0, 1000) : []) {
      if (typeof run?.image === "string" && ASSET_ID.test(run.image) && images < 150) {
        runs.push({ image: run.image });
        images++;
      } else if (typeof run?.text === "string" && remaining > 0) {
        const text = run.text.slice(0, remaining).replace(/[\r\n]/g, " ");
        remaining -= text.length;
        const color = typeof run.color === "string" && COLORS.test(run.color) ? run.color.toLowerCase() : undefined;
        const previous = runs.at(-1);
        if (text && previous?.text && previous.color === color) previous.text += text;
        else if (text) runs.push(color ? { text, color } : { text });
      }
    }
    return { indent: line?.indent === true, runs };
  });
  return { lines: lines.length ? lines : [{ indent: false, runs: [] }] };
}

function plainRichText(value) {
  return value.lines.map(({ runs }) => runs.map((run) => run.image ? "[图片]" : run.text).join("")).join("\n");
}

function normalizePreferences(value) {
  const input = value && typeof value === "object" ? value : {};
  const fonts = [];
  for (const font of Array.isArray(input.fonts) ? input.fonts.slice(0, 64) : []) {
    if (typeof font?.id !== "string" || !ASSET_ID.test(font.id) || typeof font?.name !== "string" || fonts.some(({ id }) => id === font.id)) continue;
    fonts.push({ id: font.id, name: font.name.slice(0, 120) });
  }
  return {
    ...input,
    theme: THEME_IDS.has(input.theme) ? input.theme : "cloud",
    followSystem: input.followSystem === true,
    syncWorkspace: input.syncWorkspace !== false,
    font: FONT_NAMES.has(input.font) || fonts.some(({ id }) => id === input.font) ? input.font : "Microsoft YaHei UI",
    fontSize: Number.isInteger(input.fontSize) && input.fontSize >= 10 && input.fontSize <= 36 ? input.fontSize : 16,
    fontColor: typeof input.fontColor === "string" && COLORS.test(input.fontColor) ? input.fontColor.toLowerCase() : null,
    fonts,
    debugLogs: input.debugLogs === true,
  };
}

module.exports = { ASSET_ID, normalizeRich, plainRichText, normalizePreferences };
