"""Xiangqi board, move generation, and FEN/coordinate notation."""

from collections import Counter
from typing import Iterator, Tuple


ROWS = 10
FILES = "abcdefghi"
COLS = len(FILES)
EMPTY = "."
RED = "w"
BLACK = "b"
START_FEN = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1"
ORTHOGONAL = ((-1, 0), (1, 0), (0, -1), (0, 1))
DIAGONAL = ((-1, -1), (-1, 1), (1, -1), (1, 1))
HORSE_STEPS = (
    (-2, -1, -1, 0), (-2, 1, -1, 0),
    (2, -1, 1, 0), (2, 1, 1, 0),
    (-1, -2, 0, -1), (1, -2, 0, -1),
    (-1, 2, 0, 1), (1, 2, 0, 1),
)
Move = Tuple[int, int]
Undo = Tuple[str, int, int]


def opposite(side: str) -> str:
    return BLACK if side == RED else RED


def inside(row: int, col: int) -> bool:
    return 0 <= row < ROWS and 0 <= col < COLS


def own_half(row: int, side: str) -> bool:
    return row >= 5 if side == RED else row <= 4


def palace(row: int, col: int, side: str) -> bool:
    return 3 <= col <= 5 and (7 <= row <= 9 if side == RED else 0 <= row <= 2)


def parse_move(notation: str) -> Move:
    notation = notation.strip().lower()
    if (
        len(notation) != 4
        or notation[0] not in FILES
        or notation[2] not in FILES
        or notation[1] not in "0123456789"
        or notation[3] not in "0123456789"
    ):
        raise ValueError("Use four coordinate characters, e.g. b2e2.")
    source = (9 - int(notation[1])) * COLS + FILES.index(notation[0])
    target = (9 - int(notation[3])) * COLS + FILES.index(notation[2])
    return source, target


def format_move(move: Move) -> str:
    source, target = move
    return "".join(FILES[square % COLS] + str(9 - square // COLS) for square in (source, target))


class Position:
    def __init__(self, fen: str = START_FEN):
        fields = fen.split()
        if len(fields) not in (2, 6) or fields[1] not in (RED, BLACK):
            raise ValueError("FEN requires the board and side to move (w or b).")

        ranks = fields[0].split("/")
        if len(ranks) != ROWS:
            raise ValueError("FEN must have 10 ranks.")
        board = []
        aliases = str.maketrans("heHE", "nbNB")
        for rank in ranks:
            squares = []
            for char in rank.translate(aliases):
                if char in "123456789":
                    squares.extend(EMPTY * int(char))
                elif char in "RNBAKCPrnbakcp":
                    squares.append(char)
                else:
                    raise ValueError(f"Invalid FEN piece: {char}")
            if len(squares) != COLS:
                raise ValueError("Each FEN rank must describe 9 squares.")
            board.extend(squares)

        self.board = board
        self.side = fields[1]
        self.halfmoves, self.fullmoves = 0, 1
        if len(fields) == 6:
            if fields[2:4] != ["-", "-"]:
                raise ValueError("Xiangqi FEN uses '-' for castling and en passant.")
            self.halfmoves, self.fullmoves = map(int, fields[4:])
            if self.halfmoves < 0 or self.fullmoves < 1:
                raise ValueError("Invalid FEN move counters.")

        self.kings = {}
        for side, king in ((RED, "K"), (BLACK, "k")):
            if board.count(king) != 1:
                raise ValueError("FEN must contain one general per side.")
            square = board.index(king)
            if not palace(*divmod(square, COLS), side):
                raise ValueError("Each general must be inside its own palace.")
            self.kings[side] = square

        self.repetitions = Counter({self.key(): 1})

    def key(self) -> str:
        return "".join(self.board) + self.side

    def fen(self) -> str:
        ranks = []
        for start in range(0, ROWS * COLS, COLS):
            rank = ""
            empty = 0
            for piece in self.board[start:start + COLS]:
                if piece == EMPTY:
                    empty += 1
                    continue
                if empty:
                    rank += str(empty)
                    empty = 0
                rank += piece
            if empty:
                rank += str(empty)
            ranks.append(rank)
        return "/".join(ranks) + f" {self.side} - - {self.halfmoves} {self.fullmoves}"

    def __str__(self) -> str:
        ranks = [
            f"{9 - row}  " + " ".join(self.board[row * COLS:(row + 1) * COLS])
            for row in range(ROWS)
        ]
        return "\n".join(ranks + ["   " + " ".join(FILES)])

    def make(self, move: Move) -> Undo:
        source, target = move
        piece, captured = self.board[source], self.board[target]
        undo = captured, self.halfmoves, self.fullmoves
        self.board[source] = EMPTY
        self.board[target] = piece
        if piece.lower() == "k":
            self.kings[self.side] = target
        self.halfmoves = 0 if captured != EMPTY or piece.lower() == "p" else self.halfmoves + 1
        if self.side == BLACK:
            self.fullmoves += 1
        self.side = opposite(self.side)
        return undo

    def unmake(self, move: Move, undo: Undo) -> None:
        source, target = move
        piece = self.board[target]
        self.side = opposite(self.side)
        self.board[source] = piece
        self.board[target], self.halfmoves, self.fullmoves = undo
        if piece.lower() == "k":
            self.kings[self.side] = source

    def play(self, move: Move) -> None:
        if move not in self.legal_moves():
            raise ValueError("Illegal move in this position.")
        self.make(move)
        self.repetitions[self.key()] += 1

    def in_check(self, side: str) -> bool:
        row, col = divmod(self.kings[side], COLS)
        rook, cannon, king, horse, pawn = "rcknp" if side == RED else "RCKNP"
        board = self.board

        for dr, dc in ORTHOGONAL:
            rank, file = row + dr, col + dc
            screened = False
            while inside(rank, file):
                piece = board[rank * COLS + file]
                if piece != EMPTY:
                    if screened:
                        if piece == cannon:
                            return True
                        break
                    if piece == rook or (piece == king and dc == 0):
                        return True
                    screened = True
                rank += dr
                file += dc

        for dr, dc, leg_row, leg_col in HORSE_STEPS:
            rank, file = row - dr, col - dc
            if (
                inside(rank, file)
                and board[rank * COLS + file] == horse
                and board[(rank + leg_row) * COLS + file + leg_col] == EMPTY
            ):
                return True

        # Enemy advisors and elephants cannot reach this side's palace.
        front = row - 1 if side == RED else row + 1
        if inside(front, col) and board[front * COLS + col] == pawn:
            return True
        return board[row * COLS + col - 1] == pawn or board[row * COLS + col + 1] == pawn

    def _targets(self, source: int, kind: str) -> Iterator[int]:
        row, col = divmod(source, COLS)
        side = self.side
        board = self.board
        if kind in "rc":
            for dr, dc in ORTHOGONAL:
                rank, file = row + dr, col + dc
                screened = False
                while inside(rank, file):
                    square = rank * COLS + file
                    occupied = board[square] != EMPTY
                    if kind == "r":
                        yield square
                        if occupied:
                            break
                    elif screened and occupied:
                        yield square
                        break
                    elif occupied:
                        screened = True
                    elif not screened:
                        yield square
                    rank += dr
                    file += dc
        elif kind == "n":
            for dr, dc, leg_row, leg_col in HORSE_STEPS:
                rank, file = row + dr, col + dc
                if inside(rank, file) and board[(row + leg_row) * COLS + col + leg_col] == EMPTY:
                    yield rank * COLS + file
        elif kind == "b":
            for dr, dc in DIAGONAL:
                rank, file = row + 2 * dr, col + 2 * dc
                if inside(rank, file) and own_half(rank, side) and board[(row + dr) * COLS + col + dc] == EMPTY:
                    yield rank * COLS + file
        elif kind in "ak":
            for dr, dc in (DIAGONAL if kind == "a" else ORTHOGONAL):
                rank, file = row + dr, col + dc
                if palace(rank, file, side):
                    yield rank * COLS + file
        else:
            rank = row - 1 if side == RED else row + 1
            if inside(rank, col):
                yield rank * COLS + col
            if not own_half(row, side):
                if col > 0:
                    yield source - 1
                if col < COLS - 1:
                    yield source + 1

    def legal_moves(self, *, captures_only: bool = False, sources=None) -> Iterator[Move]:
        side = self.side
        red_to_move = side == RED
        squares = range(len(self.board)) if sources is None else sources
        for source in squares:
            piece = self.board[source]
            if piece == EMPTY or piece.isupper() != red_to_move:
                continue
            for target in self._targets(source, piece.lower()):
                occupant = self.board[target]
                if captures_only and occupant == EMPTY:
                    continue
                if occupant != EMPTY and (occupant.isupper() == red_to_move or occupant.lower() == "k"):
                    continue
                move = source, target
                undo = self.make(move)
                leaves_general_in_check = self.in_check(side)
                self.unmake(move, undo)
                if not leaves_general_in_check:
                    yield move


def perft(position: Position, depth: int) -> int:
    """Count legal move sequences of exactly depth plies."""
    if depth == 0:
        return 1
    if depth == 1:
        return sum(1 for _ in position.legal_moves())
    nodes = 0
    for move in position.legal_moves():
        undo = position.make(move)
        nodes += perft(position, depth - 1)
        position.unmake(move, undo)
    return nodes
