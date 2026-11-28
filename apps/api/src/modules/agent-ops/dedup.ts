/**
 * Deterministic duplicate detection for findings (ADR-0013, Phase 3): a new
 * finding is refused when its title is very close to an existing one (in this
 * request or a previous one, whatever the human decision) and it points at
 * the same files or category. The agent gets the reference back and must
 * either skip it or state the new fact.
 */

export interface DedupCandidate {
  /** Database id (earlier findings), to record a recurrence. */
  id?: string;
  ref: string;
  title: string;
  files: string[];
  category: string;
  decision: string;
  /** Same request as the new finding. */
  sameRequest: boolean;
}

const STOP_WORDS = new Set(
  'de da do das dos em no na nos nas para por com sem que e o a os as um uma ao aos se nao mais sobre entre ou como the and for'.split(
    ' ',
  ),
);

export function titleTokens(title: string): Set<string> {
  return new Set(
    title
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .split(/[^a-z0-9_]+/)
      .filter((t) => t.length >= 3 && !STOP_WORDS.has(t)),
  );
}

export function titleSimilarity(a: string, b: string): number {
  const x = titleTokens(a);
  const y = titleTokens(b);
  if (x.size === 0 || y.size === 0) return 0;
  let common = 0;
  for (const t of x) if (y.has(t)) common++;
  return common / (x.size + y.size - common);
}

export function findDuplicate(
  draft: { title: string; files: string[]; category: string },
  existing: readonly DedupCandidate[],
): DedupCandidate | null {
  let best: { c: DedupCandidate; sim: number } | null = null;
  for (const c of existing) {
    const sim = titleSimilarity(draft.title, c.title);
    const related = c.category === draft.category || draft.files.some((f) => c.files.includes(f));
    if ((sim >= 0.6 && related) || sim >= 0.85) {
      if (!best || sim > best.sim) best = { c, sim };
    }
  }
  return best?.c ?? null;
}

const DECISION_TEXT: Record<string, string> = {
  PENDING: 'aguardando decisão',
  APPROVED: 'já aprovado',
  REJECTED: 'rejeitado por um humano',
  DEFERRED: 'adiado por um humano',
};

export function duplicateMessage(c: DedupCandidate): string {
  const where = c.sameRequest ? 'nesta solicitação' : 'em análise anterior';
  return `Possível duplicata de ${c.ref} (${where}, ${DECISION_TEXT[c.decision] ?? c.decision}): "${c.title}". Não registre de novo; se houver um fato novo, deixe-o explícito no título e na evidência.`;
}
