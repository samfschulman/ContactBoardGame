"""
Minimal text-based interface for exercising board.py's game logic.

Enforces turn structure (see rules.png):
  - Each turn: up to 2 moves (2 different pieces), 1 rotation, 1 attack,
    in any order, any of which may be skipped.
  - Whichever player goes first is limited to a single move on their
    very first turn (no rotate, no attack).
  - Victory is checked after every individual action, since the rules
    say the game ends "the moment" a player holds all three objectives.
"""

from classes import Board, Color, Direction

DIR_ARROWS = {
    Direction.N: "^",
    Direction.E: ">",
    Direction.S: "v",
    Direction.W: "<",
}

PIECE_LETTERS = {
    "Kicker": "K",
    "Lancer": "L",
    "Sprinter": "E",
    "Blocker": "B",
    "Crusher": "C",
}

COLOR_LETTER = {
    Color.WHITE: "w",
    Color.BLACK: "b",
}


def fmt_pos(pos: tuple[int, int]) -> str:
    return f"({pos[0]},{pos[1]})"


def parse_pos(s: str) -> tuple[int, int] | None:
    s = s.strip()
    parts = s.replace("(", "").replace(")", "").split(",")
    if len(parts) != 2:
        return None
    try:
        return (int(parts[0].strip()), int(parts[1].strip()))
    except ValueError:
        return None


def render_board(board: Board) -> str:
    lines = []
    header = "     " + " ".join(f"{x:>3}" for x in range(board.LEFT, board.RIGHT + 1))
    lines.append(header)
    for y in range(board.TOP, board.BOTTOM - 1, -1):
        row_cells = []
        for x in range(board.LEFT, board.RIGHT + 1):
            pos = (x, y)
            if pos in board._map:
                piece = board._map[pos]
                cell = COLOR_LETTER[piece.color] + PIECE_LETTERS[type(piece).__name__] + DIR_ARROWS[piece.direction]
            elif pos in board.OBJECTIVES:
                cell = " * "
            else:
                cell = " . "
            row_cells.append(cell)
        lines.append(f"{y:>4} " + " ".join(row_cells))
    return "\n".join(lines)


def describe_piece(pos: tuple[int, int], piece) -> str:
    return (
        f"{fmt_pos(pos)}: {COLOR_LETTER[piece.color]}{type(piece).__name__} "
        f"facing {piece.direction.name} (moves={piece.moves}, "
        f"shields={sorted(s.name for s in piece.shields)})"
    )


def choose_from_list(prompt: str, options: list[str]) -> int | None:
    """Prints numbered options plus a cancel option. Returns index or None if cancelled."""
    print(prompt)
    for i, opt in enumerate(options, start=1):
        print(f"  {i}. {opt}")
    print("  0. Cancel")
    while True:
        raw = input("> ").strip()
        if raw == "0":
            return None
        if raw.isdigit() and 1 <= int(raw) <= len(options):
            return int(raw) - 1
        print("Invalid choice, try again.")


def do_move(board: Board, color: Color, moved_ids: set[int]) -> bool:
    """Returns True if a move was made."""
    pieces = {pos: p for pos, p in board.get_pieces(color).items() if id(p) not in moved_ids}
    if not pieces:
        print("No un-moved pieces left this turn.")
        return False

    positions = sorted(pieces.keys())
    labels = [describe_piece(pos, pieces[pos]) for pos in positions]
    idx = choose_from_list("Choose a piece to move:", labels)
    if idx is None:
        return False
    src = positions[idx]

    legal = sorted(board.get_legalmoves(src))
    if not legal:
        print("That piece has no legal moves.")
        return False
    dest_labels = [fmt_pos(p) for p in legal]
    idx2 = choose_from_list(f"Choose a destination for {fmt_pos(src)}:", dest_labels)
    if idx2 is None:
        return False
    dest = legal[idx2]

    piece = board._map[src]
    board.move_piece(src, dest)
    moved_ids.add(id(piece))
    print(f"Moved {fmt_pos(src)} -> {fmt_pos(dest)}")
    return True


def do_rotate(board: Board, color: Color) -> bool:
    pieces = board.get_pieces(color)
    if not pieces:
        return False
    positions = sorted(pieces.keys())
    labels = [describe_piece(pos, pieces[pos]) for pos in positions]
    idx = choose_from_list("Choose a piece to rotate:", labels)
    if idx is None:
        return False
    pos = positions[idx]

    dir_options = [d.name for d in Direction]
    idx2 = choose_from_list(f"Choose new facing for {fmt_pos(pos)}:", dir_options)
    if idx2 is None:
        return False
    new_dir = list(Direction)[idx2]

    board.turn_piece(pos, new_dir)
    print(f"Rotated {fmt_pos(pos)} to face {new_dir.name}")
    return True


def do_attack(board: Board, color: Color) -> bool:
    pieces = board.get_pieces(color)
    attackers = {pos: p for pos, p in pieces.items() if board.get_attacks(pos)}
    if not attackers:
        print("No piece currently has a valid attack.")
        return False

    positions = sorted(attackers.keys())
    labels = [describe_piece(pos, attackers[pos]) for pos in positions]
    idx = choose_from_list("Choose an attacking piece:", labels)
    if idx is None:
        return False
    src = positions[idx]

    targets = sorted(board.get_attacks(src))
    target_labels = [
        f"{fmt_pos(t)} ({describe_piece(t, board._map[t])})" for t in targets
    ]
    idx2 = choose_from_list(f"Choose a target for {fmt_pos(src)} to attack:", target_labels)
    if idx2 is None:
        return False
    dest = targets[idx2]

    board.attack_piece(src, dest)
    print(f"{fmt_pos(src)} attacked and captured {fmt_pos(dest)}")
    return True


def take_turn(board: Board, color: Color, is_very_first_turn: bool) -> Color | None:
    """Runs one player's turn. Returns a winning Color if the game ends, else None."""
    moves_left = 1 if is_very_first_turn else 2
    rotate_left = 0 if is_very_first_turn else 1
    attack_left = 0 if is_very_first_turn else 1
    moved_ids: set[int] = set()

    print(f"\n=== {color.name}'s turn ===")
    if is_very_first_turn:
        print("(First turn of the game: limited to a single move, no rotate/attack.)")

    while True:
        print("\n" + render_board(board))
        print(
            f"\nRemaining this turn -> moves: {moves_left}, "
            f"rotate: {rotate_left}, attack: {attack_left}"
        )

        options = []
        actions = []
        if moves_left > 0:
            options.append("Move a piece")
            actions.append("move")
        if rotate_left > 0:
            options.append("Rotate a piece")
            actions.append("rotate")
        if attack_left > 0:
            options.append("Attack with a piece")
            actions.append("attack")
        options.append("End turn")
        actions.append("end")

        idx = choose_from_list("What would you like to do?", options)
        if idx is None:
            continue  # cancel at top level just re-shows the menu
        action = actions[idx]

        if action == "end":
            break
        elif action == "move":
            if do_move(board, color, moved_ids):
                moves_left -= 1
        elif action == "rotate":
            if do_rotate(board, color):
                rotate_left -= 1
        elif action == "attack":
            if do_attack(board, color):
                attack_left -= 1

        winner = board.check_victory()
        if winner is not None:
            return winner

        if moves_left == 0 and rotate_left == 0 and attack_left == 0:
            print("\nNo actions left, ending turn automatically.")
            break

    return None


def main():
    print("=== Tabletop Prototype: Text CLI ===")
    idx = choose_from_list("Who goes first?", ["White", "Black"])
    first = Color.WHITE if idx in (None, 0) else Color.BLACK
    second = Color.BLACK if first == Color.WHITE else Color.WHITE

    board = Board()
    turn_color = first
    is_first_turn = True

    while True:
        winner = take_turn(board, turn_color, is_first_turn)
        is_first_turn = False
        if winner is not None:
            print("\n" + render_board(board))
            print(f"\n*** {winner.name} WINS! ***")
            break
        turn_color = second if turn_color == first else first


if __name__ == "__main__":
    main()