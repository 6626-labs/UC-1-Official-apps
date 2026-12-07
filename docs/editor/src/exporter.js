// Export from the open editor. The converters live in a lazily loaded
// chunk so they cross the USB link only when someone exports.
import { toast } from "./ui.js";

export async function exportAs(ed, fmt) {
  try {
    await ed.flush();
    const io = await import("./io/export.js");
    const env = { ...ed.env, content: ed.view.state.doc.toJSON() };
    await io.downloadEnvelope(env, ed.meta.id, ed.meta.title, fmt, ed.layoutInfo);
  } catch (err) {
    console.error(err);
    toast(err.message || "The export failed.", { bad: true });
  }
}
