import { useState } from "react";
import { api } from "./api";

export function ExportButton({ code, kind, disabled }: {
  code: string;
  kind: "private-chats" | "decisions";
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const personal = kind === "private-chats";

  async function download() {
    setBusy(true);
    setError("");
    try {
      const { transcript } = await api.exportText(code, kind);
      const url = URL.createObjectURL(new Blob([transcript], { type: "text/plain;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `crosscheck-${code}-${kind}-${new Date().toISOString().slice(0, 10)}.txt`;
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
        title={personal ? "Download your personal conversations from all meetings in this group" : "Download decisions from all meetings in this group"}>
        {busy ? "Exporting…" : personal ? "Export my chats" : "Export group log"}
      </button>
      {error && <p className="error small-note" role="alert">{error}</p>}
    </div>
  );
}
