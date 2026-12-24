import type { BoatTemplate, CatalogueMatch, ChangeEntry, ImportDecision, ImportPreview, Installation, Op, TellResult } from "@james/marine/boat";
import { request } from "./api";

export type BoatDataset = "owner" | "demo";
export type HistoryItem = Omit<ChangeEntry, "diffs">;
export interface BoatState {
  installation: Installation;
  history: HistoryItem[];
}
export type ImportAnswer = { available: true; snapshot: string; preview: ImportPreview } | { available: false; problem: string; message: string };

/** Short, anonymous label for this browser in the change history. */
const client = /iPad|Tablet/i.test(navigator.userAgent) ? "Tablet" : /Mobi/i.test(navigator.userAgent) ? "Phone" : "Computer";
const root = "/api/v1/boat";

export const boatApi = {
  get: (ds: BoatDataset) => request<BoatState & { tell: { label: string; sendsDataOffBoat: boolean }; wiring: boolean }>("GET", `${root}/${ds}`),
  revision: (ds: BoatDataset) => request<{ revision: number }>("GET", `${root}/${ds}/revision`),
  ops: (ds: BoatDataset, baseRevision: number, ops: Op[], source: "owner" | "text" = "owner") => request<BoatState>("POST", `${root}/${ds}/ops`, { baseRevision, ops, source, client }),
  undo: (ds: BoatDataset, baseRevision: number, changeId: string | null) => request<BoatState & { undid: string }>("POST", `${root}/${ds}/undo`, { baseRevision, changeId, client }),
  reset: (ds: BoatDataset, baseRevision: number) => request<BoatState>("POST", `${root}/${ds}/reset`, { baseRevision, confirm: true, client }),
  tell: (ds: BoatDataset, text: string, choices: Record<string, string>) => request<TellResult>("POST", `${root}/${ds}/tell`, { text, choices }),
  search: (q: string, year: number | null) => request<{ matches: CatalogueMatch[] }>("GET", `${root}/catalogue?q=${encodeURIComponent(q)}${year ? `&year=${year}` : ""}`),
  template: (id: string, version: number) => request<BoatTemplate>("GET", `${root}/catalogue/${id}/${version}`),
  generic: () => request<BoatTemplate>("GET", `${root}/catalogue/generic`),
  importPreview: () => request<ImportAnswer>("POST", `${root}/owner/import/preview`, {}),
  importApply: (baseRevision: number, snapshot: string, decisions: Record<string, ImportDecision>) => request<BoatState>("POST", `${root}/owner/import/apply`, { baseRevision, snapshot, decisions, client }),
};
