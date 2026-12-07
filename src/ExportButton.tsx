import { useState } from "react";
import { api } from "./api";

export function ExportButton({ code, disabled }: { code: string; disabled: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function download() {
    setBusy(true);
    setError("");
    try {
      const { transcript } = await api.exportChat(code);
      const url = URL.createObjectURL(new Blob([transcript], { type: "text/plain;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `crosscheck-${code}-chat-${new Date().toISOString().slice(0, 10)}.txt`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Download failed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <button className="btn ghost small" type="button" disabled={disabled || busy} onClick={() => void download()}
        title="Download the team chat, your Personal Agent conversations, and the decision log across this group’s meetings">
        {busy ? "Exporting…" : "Export chat"}
      </button>
      {error && <p className="error small-note" role="alert">{error}</p>}
    </div>
  );
}
