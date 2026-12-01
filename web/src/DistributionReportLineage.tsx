import { useEffect, useState } from "react";
import { checkedDistributionReportLineage } from "../../src/v2/distribution-report-lineage-client.mjs";
import type { DistributionReportLineage as Lineage } from "../../src/v2/distribution-report-lineage-client.mjs";
import type { PublishedReportReceipt } from "../../src/v2/published-report-client.mjs";

export function DistributionReportLineage({ api, receipt }: {
  api: <T>(path: string) => Promise<T>;
  receipt: PublishedReportReceipt;
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState<Lineage>();
  const [error, setError] = useState("");
  const path = "/reports/published/requests/" + receipt.requestId + "/lineage";
  useEffect(() => {
    if (!open) return;
    let active = true;
    void api(path).then(response => checkedDistributionReportLineage(response, { receipt })).then(
      lineage => { if (active) setValue(lineage); },
      cause => { if (active) setError((cause as Error).message); },
    );
    return () => { active = false; };
  }, [api, path, receipt, open]);

  return <section className="report-lineage-v2" aria-label="持仓分布溯源">
    <button className="button" aria-expanded={open} onClick={() => {
      setValue(undefined); setError(""); setOpen(!open);
    }}>{open ? "收起分布溯源" : "核对分布报表来源"}</button>
    {open && (value ? <>
      <h4>原批次与报表运行已核对</h4>
      <p>{value.release.businessDate} · 第 {value.batch.sequence} 批 · {value.snapshot.rowCount} 条分类记录</p>
      <p>批次 <code title={value.batch.id}>{value.batch.id.slice(0, 8)}</code> · 报表运行 <code title={value.report.runId}>{value.report.runId.slice(0, 8)}</code></p>
      <p>溯源摘要 <code title={value.digest}>{value.digest.slice(0, 12)}</code></p>
      <a className="button" href={"/api/v2" + path + "?download_digest=" + value.digest}>下载分布溯源 JSON</a>
    </> : error ? <p role="alert">{error}</p> : <p role="status">正在核对原批次与报表快照…</p>)}
  </section>;
}
