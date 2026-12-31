// Import rows from a CSV file into the open board.
import { useState } from "react";
import { Upload } from "lucide-react";
import { useBoardCtx } from "../../lib/board";
import { api } from "../../lib/api";
import { toast, toastError } from "../../lib/toast";
import { CsvPicker, useCsv } from "../CsvImport";
import { Modal, Spinner } from "../ui";

export default function ImportModal({ onClose }: { onClose: () => void }) {
  const { bundle, derived, actions } = useBoardCtx();
  const csv = useCsv(derived.columns);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ created: number }>(`/boards/${bundle.board.id}/import`, csv.payload());
      toast(`Imported ${r.created} ${bundle.board.item_noun}${r.created === 1 ? "" : "s"}`, { icon: "📥" });
      await actions.reload();
      onClose();
    } catch (e) {
      toastError(e);
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title="Import from CSV" width={820} footer={
      <>
        <button className="btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn-primary" disabled={!csv.ready || busy} onClick={run}>{busy ? <Spinner size={15} className="text-white" /> : <Upload size={15} />} Import{csv.ready ? ` ${csv.count} rows` : ""}</button>
      </>
    }>
      <CsvPicker csv={csv} columns={derived.columns} />
    </Modal>
  );
}
