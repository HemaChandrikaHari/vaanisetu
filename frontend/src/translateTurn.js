import { FirebaseAuthentication } from "@capacitor-firebase/authentication";

export async function translateTurn(apiBase, blob, source, target) {
  const { token } = await FirebaseAuthentication.getIdToken({ forceRefresh: true });
  if (!token) throw new Error("Please sign in again.");
  const auth = { Authorization: "Bearer " + token };
  const json = { ...auth, "Content-Type": "application/json" };
  const form = new FormData();
  const ext = blob.type.includes("mp4") ? "mp4" : blob.type.includes("ogg") ? "ogg" : "webm";
  form.append("file", blob, "turn." + ext);
  async function checked(path, options) {
    const response = await fetch(apiBase + path, options);
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(typeof error.detail === "string" ? error.detail : "Voice processing failed: " + response.status);
    }
    return response;
  }
  const speech = await checked("/api/speech/transcribe?language_code=" + encodeURIComponent(source), { method: "POST", headers: auth, body: form });
  const { transcript } = await speech.json();
  if (!transcript?.trim()) throw new Error("No speech recognised.");
  const translation = await checked("/api/translation/translate", { method: "POST", headers: json, body: JSON.stringify({ text: transcript, source_language_code: source, target_language_code: target }) });
  const { translated_text } = await translation.json();
  const voice = await checked("/api/speech/synthesize", { method: "POST", headers: json, body: JSON.stringify({ text: translated_text, language_code: target }) });
  return voice.blob();
}
