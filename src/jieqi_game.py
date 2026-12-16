"""Finite Jieqi subgames. Only the referee has access to the deal."""
from dataclasses import dataclass, field
from itertools import permutations, product

from board import BLACK, COLS, DIAGONAL, EMPTY, RED, Position, format_move, inside, parse_move


VALUES = {"k": 0, "r": 950, "c": 460, "n": 440, "b": 210, "a": 210, "p": 100}


@dataclass(frozen=True)
class Case:
    fen: str  # Covered squares show the public movement role.
    red: tuple
    black: tuple
    red_pool: str
    black_pool: str

    def deals(self):
        squares = [parse_move(s + s)[0] for s in self.red + self.black]
        for r, b in product(permutations(self.red_pool), permutations(self.black_pool)):
            yield dict(zip(squares, r + b, strict=True))


CASES = {
    "cannon": Case("1n2k4/9/1c7/9/9/4P4/9/1C7/9/1N2K4 w",
                   ("b0", "b2"), ("b9", "b7"), "RP", "rp"),
    "flank": Case("4k4/9/1c7/p8/2N6/n3P4/2P6/9/9/R3K4 w",
                  ("a0", "c3"), ("a6", "b7"), "RC", "rn"),
}


class Referee(Position):
    def __init__(self, fen, dark):
        super().__init__(fen)
        self.dark = dark.copy()

    def _targets(self, source, kind):
        if source in self.dark or kind not in ("a", "b"):
            yield from super()._targets(source, kind)
            return
        row, col = divmod(source, COLS)
        step = 1 if kind == "a" else 2
        for dr, dc in DIAGONAL:
            r, c = row + step * dr, col + step * dc
            if inside(r, c) and (step == 1 or self.board[source + dr * COLS + dc] == EMPTY):
                yield r * COLS + c

    def in_check(self, side):
        if super().in_check(side):
            return True
        row, col = divmod(self.kings[side], COLS)
        advisor, elephant = "ab" if side == RED else "AB"
        for dr, dc in DIAGONAL:
            middle = (row + dr) * COLS + col + dc
            if inside(row + dr, col + dc) and self.board[middle] == advisor and middle not in self.dark:
                return True
            if inside(row + 2 * dr, col + 2 * dc):
                far = (row + 2 * dr) * COLS + col + 2 * dc
                if self.board[far] == elephant and far not in self.dark and self.board[middle] == EMPTY:
                    return True
        return False

    def choices(self, width):
        # Tie-breaks are deterministic and independent of every hidden identity.
        def priority(move):
            src, dst = move
            return self.board[dst] == EMPTY, src not in self.dark, format_move(move)
        return sorted(self.legal_moves(), key=priority)[:width]

    def advance(self, move):
        """Apply an already legal move to a copy. Return public and private observations."""
        child = Referee(self.fen(), self.dark)
        src, dst = move
        child.make(move)
        shown = child.dark.pop(src, None)
        taken = child.dark.pop(dst, None)
        if shown:
            child.board[dst] = shown
        return child, (format_move(move), shown), taken

    def material(self):
        pieces = [self.dark.get(i, p) for i, p in enumerate(self.board) if p != EMPTY]
        return sum((1 if p.isupper() else -1) * VALUES[p.lower()] for p in pieces) / 3000


@dataclass(eq=False)
class Node:
    info: int
    children: list = field(default_factory=list)  # Nodes or terminal red payoffs


@dataclass
class Info:
    side: str
    actions: tuple
    parent: tuple | None  # preceding own information set and action
    nodes: list = field(default_factory=list)


class Game:
    def __init__(self, case, depth=4, width=3):
        self.infos = []
        self.ids = {}
        self.roots = []
        self.depth, self.width = depth, width
        self.leaves = 0
        for deal in case.deals():
            board = Referee(case.fen, deal)
            if board.in_check(BLACK):
                raise ValueError("Black is already in check before Red's move")
            self.roots.append(self._build(board, (), {RED: (), BLACK: ()}, {RED: None, BLACK: None}))

    def _build(self, board, history, private, parents):
        side = board.side
        moves = board.choices(self.width)
        if len(history) == self.depth or not moves:
            self.leaves += 1
            if not moves:
                return -1.0 if side == RED else 1.0
            return board.material()

        key = side, history, private[side]
        idx = self.ids.setdefault(key, len(self.infos))
        actions = tuple(map(format_move, moves))
        if idx == len(self.infos):
            self.infos.append(Info(side, actions, parents[side]))
        info = self.infos[idx]
        if (info.actions, info.parent) != (actions, parents[side]):
            raise ValueError("Inconsistent legal actions or imperfect recall")
        node = Node(idx)
        info.nodes.append(node)
        for a, move in enumerate(moves):
            child, public, taken = board.advance(move)
            observations = private.copy()
            if taken:
                observations[side] += ((len(history), taken),)
            previous = {**parents, side: (idx, a)}
            node.children.append(self._build(child, history + (public,), observations, previous))
        return node
