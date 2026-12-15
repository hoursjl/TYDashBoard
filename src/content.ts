export type RichRun = { text: string; color?: string } | { image: string };
export type RichLine = { runs: RichRun[]; indent: boolean };
export type RichText = { lines: RichLine[] };
export const fromPlain = (text: string): RichText => ({ lines: text.split(/\r\n?|\n/).map((line) => ({ indent: false, runs: line ? [{ text: line }] : [] })) });
export const plainText = (value: RichText) => value.lines.map(({ runs }) => runs.map((run) => "image" in run ? "[图片]" : run.text).join("")).join("\n");
export const emptyRich = fromPlain("");
export const assetUrl = (kind: "font" | "image" | "thumb", id: string) => `board-asset://${kind}/${id}`;
