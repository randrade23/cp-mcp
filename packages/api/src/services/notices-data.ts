/**
 * Notices kept by hand, reviewed one by one. To add one: a unique `id`, the page that announced it as `sourceUrl`, a
 * short Portuguese `text` in our own words (never copied), the same in English in `textEn` (both at most 200
 * characters) and the `period`, in Lisbon time. It stops showing at `until`;
 * delete the entry some time after. Validated at start-up and by the tests.
 */
import type { Notice } from "./notices.js";

export const NOTICES: readonly Notice[] = [
  {
    // The strike itself runs from 20:00 to 06:00; CP expects disruption to its long-distance trains on both days.
    id: "greve-ano-novo-2027",
    sourceUrl: "https://eco.sapo.pt/2026/12/18/natal-e-passagem-de-ano-marcados-por-greves-nos-transportes-veja-as-datas-das-paralisacoes/",
    publishedAt: "2026-12-18",
    text: "Greve total dos maquinistas da CP das 20h00 de 31 de dezembro às 06h00 de 1 de janeiro. Pode haver supressões ao longo dos dois dias: confirme o seu comboio junto da CP.",
    textEn: "Full strike by CP train drivers from 20:00 on 31 December to 06:00 on 1 January. Trains may be cancelled throughout both days: check your train with CP.",
    period: { from: "2026-12-31T00:00", until: "2027-01-02T00:00" },
  },
];
