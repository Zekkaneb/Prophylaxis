import { Chess } from 'chess.js';

/**
 * A move tree, the way a review board keeps side lines.
 *
 * One node per move; `children[id]` lists the replies from that position and
 * its first entry is the line a scoresheet would print. Anything after the
 * first child is a variation the player played on the board, so the game's own
 * line is never overwritten by exploring something else.
 */
export interface LineNode {
  id: string;
  parent: string | null;
  san: string;
  uci: string;
  /** Position after this move. */
  fen: string;
  color: 'w' | 'b';
  number: number;
  /** Plies from the tree's root to this node. */
  ply: number;
}

export interface LineTree {
  root: string;
  nodes: Record<string, LineNode>;
  children: Record<string, string[]>;
}

export const ROOT_ID = 'root';

let nodeSeq = 0;

export function createLineTree(fen: string): LineTree {
  return {
    root: ROOT_ID,
    nodes: {
      [ROOT_ID]: { id: ROOT_ID, parent: null, san: '', uci: '', fen, color: 'w', number: 1, ply: 0 },
    },
    children: { [ROOT_ID]: [] },
  };
}

function attach(
  tree: LineTree,
  fromId: string,
  move: { uci: string; san: string; fen: string; id?: string },
): { tree: LineTree; id: string } | null {
  const parent = tree.nodes[fromId];
  if (!parent) return null;

  const [, turn, , , , fullmove] = parent.fen.split(' ');
  const id = move.id ?? `n${(nodeSeq += 1)}`;
  const node: LineNode = {
    id,
    parent: fromId,
    san: move.san,
    uci: move.uci,
    fen: move.fen,
    color: turn === 'b' ? 'b' : 'w',
    number: Number.parseInt(fullmove ?? '1', 10) || 1,
    ply: parent.ply + 1,
  };

  return {
    tree: {
      ...tree,
      nodes: { ...tree.nodes, [id]: node },
      children: {
        ...tree.children,
        [fromId]: [...(tree.children[fromId] ?? []), id],
        [id]: [],
      },
    },
    id,
  };
}

/**
 * Plays `uci` below `fromId`. The same move played twice on the same position
 * walks the existing branch instead of duplicating it, so the first line stays
 * the scoresheet line and only a genuinely different move starts a side line.
 */
export function appendUci(
  tree: LineTree,
  fromId: string,
  uci: string,
): { tree: LineTree; id: string; created: boolean } | null {
  if (!tree.nodes[fromId] || !uci) return null;

  const existing = (tree.children[fromId] ?? []).find(
    (childId) => tree.nodes[childId]?.uci === uci,
  );
  if (existing) return { tree, id: existing, created: false };

  const game = new Chess(tree.nodes[fromId].fen);
  let san: string;
  try {
    const move = game.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      ...(uci.length > 4 ? { promotion: uci[4] } : {}),
    });
    san = move.san;
  } catch {
    return null;
  }

  const attached = attach(tree, fromId, { uci, san, fen: game.fen() });
  return attached ? { ...attached, created: true } : null;
}

/**
 * Builds the scoresheet line from moves that are already known (a stored game,
 * a PGN), numbered `m1…mN` so navigation can address a ply directly.
 */
export function buildLine(
  rootFen: string,
  moves: readonly { uci: string; san: string; fen: string }[],
): LineTree {
  let tree = createLineTree(rootFen);
  let cursor = tree.root;
  moves.forEach((move, index) => {
    const attached = attach(tree, cursor, { ...move, id: `m${index + 1}` });
    if (!attached) return;
    tree = attached.tree;
    cursor = attached.id;
  });
  return tree;
}

/** Root → node, so a line can be described from its start. */
export function pathTo(tree: LineTree, id: string): LineNode[] {
  const out: LineNode[] = [];
  let cursor: string | null = id;
  const guard = new Set<string>();
  while (cursor && tree.nodes[cursor] && !guard.has(cursor)) {
    guard.add(cursor);
    out.push(tree.nodes[cursor]);
    cursor = tree.nodes[cursor].parent;
  }
  return out.reverse();
}

/** The line a scoresheet prints: root, then the first child all the way down. */
export function mainLine(tree: LineTree): LineNode[] {
  return pathTo(tree, deepestFirstChild(tree));
}

function deepestFirstChild(tree: LineTree): string {
  let cursor = tree.root;
  const guard = new Set<string>([cursor]);
  for (;;) {
    const next = tree.children[cursor]?.[0];
    if (!next || !tree.nodes[next] || guard.has(next)) return cursor;
    guard.add(next);
    cursor = next;
  }
}

/** Plies in the longest line under the root, for a transport's readout. */
export function deepestLine(tree: LineTree): number {
  let best = 0;
  const stack: Array<[string, number]> = [[tree.root, 0]];
  while (stack.length > 0) {
    const [id, depth] = stack.pop()!;
    best = Math.max(best, depth);
    for (const child of tree.children[id] ?? []) stack.push([child, depth + 1]);
  }
  return best;
}

/** One move of a side line, written the way a scoresheet writes it. */
export interface LineToken {
  id: string;
  label: string;
}

export interface VariationRow {
  /** Main-line node whose row this variation is printed after. */
  anchor: string;
  depth: number;
  tokens: LineToken[];
}

function tokenLabel(node: LineNode, first: boolean): string {
  if (node.color === 'w') return `${node.number}. ${node.san}`;
  return first ? `${node.number}… ${node.san}` : node.san;
}

/**
 * Side lines laid out for the move list: every line under the scoresheet line,
 * with the main-line row it belongs after and how deep it is nested.
 */
export function variationRows(tree: LineTree): VariationRow[] {
  const rows: VariationRow[] = [];

  const emit = (startId: string, depth: number, anchor: string) => {
    const tokens: LineToken[] = [];
    const nested: string[] = [];
    let cursor: string | null = startId;
    const guard = new Set<string>();
    while (cursor && tree.nodes[cursor] && !guard.has(cursor)) {
      guard.add(cursor);
      const node = tree.nodes[cursor];
      tokens.push({ id: node.id, label: tokenLabel(node, tokens.length === 0) });
      const kids: string[] = tree.children[cursor] ?? [];
      for (let index = 1; index < kids.length; index += 1) nested.push(kids[index]);
      cursor = kids[0] ?? null;
    }
    if (tokens.length === 0) return;
    rows.push({ anchor, depth, tokens });
    for (const alternative of nested) emit(alternative, depth + 1, anchor);
  };

  const main = mainLine(tree);
  for (let index = 0; index < main.length; index += 1) {
    const node = main[index];
    const kids = tree.children[node.id] ?? [];
    /* An alternative replaces the next main move, so it prints after that
       move's row — or after this one when the scoresheet line ends here. */
    const anchor = main[index + 1]?.id ?? node.id;
    for (let alt = 1; alt < kids.length; alt += 1) emit(kids[alt], 0, anchor);
  }

  return rows;
}

/** Side lines grouped by the main-line row they print after. */
export function variationRowsByAnchor(tree: LineTree): Map<string, VariationRow[]> {
  const grouped = new Map<string, VariationRow[]>();
  for (const row of variationRows(tree)) {
    const list = grouped.get(row.anchor);
    if (list) list.push(row);
    else grouped.set(row.anchor, [row]);
  }
  return grouped;
}
