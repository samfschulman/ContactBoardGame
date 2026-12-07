import enum
import uuid
import abc

class Direction(enum.Enum):
    N = 0
    E = 1
    S = 2
    W = 3
    
    def orient(self, d:Direction):
        return Direction((self.value + d.value)%4)
    
    def reverse(self):
        return Direction((self.value+2)%4)

class Color(enum.Enum):
    WHITE = 0
    BLACK = 1

class Piece:
    guid:int
    moves:int
    shields:set[Direction]
    direction:Direction
    color:Color
    _registry:dict[str, type[Piece]] = {}
    
    def __init_subclass__(cls, **kwargs):
        super().__init_subclass__(**kwargs)
        Piece._registry[cls.__name__] = cls

    def __init__(self, moves:int, shields:set[Direction], direction:Direction, color:Color, guid:int = None):
        self.guid = guid if guid is not None else uuid.uuid4().int
        self.moves = moves
        self.shields = shields
        self.direction = direction
        self.color = color
    
    def to_dict(self) -> dict:
        return {
            "type": type(self).__name__,
            "guid": self.guid,
            "direction": self.direction.value,
            "color": self.color.value
        }
    
    @classmethod
    def from_dict(cls, d:dict) -> Piece:
        target_cls = cls._registry[d["type"]]
        return target_cls(
            direction = Direction(d["direction"]),
            color = Color(d["color"]),
            guid = d["guid"]
        )

class Kicker(Piece):
    
    def __init__(self, *args, **kwargs):
        super().__init__(
            2,
            set((Direction.N, )),
            *args,
            **kwargs
        )

class Lancer(Piece):
    
    def __init__(self, *args, **kwargs):
        super().__init__(
            2,
            set((Direction.N, Direction.S)),
            *args,
            **kwargs
        )

class Sprinter(Piece):
    
    def __init__(self, *args, **kwargs):
        super().__init__(
            3,
            set((Direction.N, )),
            *args,
            **kwargs
        )

class Blocker(Piece):
    
    def __init__(self, *args, **kwargs):
        super().__init__(
            1,
            set((Direction.N, Direction.E)),
            *args,
            **kwargs
        )

class Crusher(Piece):
    
    def __init__(self, *args, **kwargs):
        super().__init__(
            1,
            set((Direction.N, )),
            *args,
            **kwargs
        )

class Board(abc.ABC):
    _map:dict[tuple[int, int], Piece]
    LEFT = -4
    RIGHT = 4
    BOTTOM = -5
    TOP = 5
    OBJECTIVES = [
        (-3, 0),
        (0, 0),
        (3, 0)
    ]
        
    def get_by_guid(self, guid:int) -> tuple[tuple[int, int], Piece]:
        for pos, piece in self._map.items():
            if piece.guid == guid:
                return pos, piece

    def get_pieces(self, color:Color) -> dict[tuple[int, int], Piece]:
        return {pos:self._map[pos] for pos in self._map if self._map[pos].color == color}
    
    def get_legalmoves(self, guid:int) -> set[tuple[int, int]]:
        pos, piece = self.get_by_guid(guid)
        
        legal_moves = set()
        legal_moves.add(pos)
        
        for i in range(piece.moves):
            new_legal_moves = legal_moves.copy()
            for tile in legal_moves:
                # add all legal one-space moves from this tile
                for step in [(-1, 0), (1, 0), (0, 1), (0, -1)]:
                    new_tile = (tile[0]+step[0], tile[1]+step[1])
                    # verify legality
                    if new_tile == tile:
                        continue
                    if new_tile in self._map.keys():
                        continue
                    if new_tile[0] < self.LEFT or new_tile[0] > self.RIGHT:
                        continue
                    if new_tile[1] < self.BOTTOM or new_tile[1] > self.TOP:
                        continue
                    new_legal_moves.add(new_tile)
            legal_moves = new_legal_moves
        
        # can't move to yourself
        legal_moves.remove(pos)
        
        return legal_moves
    
    def get_attacks(self, guid:int) -> set[tuple[int, int]]:
        pos, piece = self.get_legalmoves(guid)
        
        attacks = set()
        
        for step, dir in [
            ((-1, 0), Direction.W),
            ((1, 0), Direction.E),
            ((0, 1), Direction.N),
            ((0, -1), Direction.S)
            ]:
            new_tile = (pos[0]+step[0], pos[1]+step[1])
            # verify move legality
            if new_tile[0] < self.LEFT or new_tile[0] > self.RIGHT:
                continue
            if new_tile[1] < self.BOTTOM or new_tile[1] > self.TOP:
                continue
            # check for vulnerable opponent
            if new_tile in self._map.keys():
                target = self._map[new_tile]
                if target.color != piece.color:
                    # attacking piece must have shield oriented with attack direction
                    # defending piece must NOT have shield oriented OPPOSITE attack direction
                    piece_shields_oriented = set(shield.orient(piece.direction) for shield in piece.shields)
                    target_shields_oriented = set(shield.orient(target.direction) for shield in target.shields)
                    if dir in piece_shields_oriented and dir.reverse() not in target_shields_oriented:
                        attacks.add(new_tile)
        return attacks
    
    def check_victory(self) -> Color|None:
        for obj in self.OBJECTIVES:
            if obj not in self._map.keys():
                return None
        
        if self._map[self.OBJECTIVES[0]].color == self._map[self.OBJECTIVES[1]].color == self._map[self.OBJECTIVES[2]].color:
            return self._map[self.OBJECTIVES[0]].color
        
        return None

    @abc.abstractmethod
    def move_piece(self, guid:int, dest:tuple[int, int]) -> None:
        pass
    
    @abc.abstractmethod
    def turn_piece(self, guid:int, direction:Direction) -> None:
        pass

    @abc.abstractmethod
    def attack_piece(self, guid:int, dest:tuple[int, int]) -> None:
        pass
    
    def from_dict() -> Board:
        pass #TODO
    
class LocalBoard(Board):
    def __init__(self):
        self._map = {
            (-3, -4): Kicker(direction = Direction.N, color = Color.WHITE),
            (-2, -4): Blocker(direction = Direction.N, color = Color.WHITE),
            (-1, -4): Kicker(direction = Direction.N, color = Color.WHITE),
            (0, -4): Crusher(direction = Direction.N, color = Color.WHITE),
            (1, -4): Kicker(direction = Direction.N, color = Color.WHITE),
            (2, -4): Blocker(direction = Direction.W, color = Color.WHITE),
            (3, -4): Kicker(direction = Direction.N, color = Color.WHITE),
            (-2, -5): Sprinter(direction = Direction.N, color = Color.WHITE),
            (-1, -5): Lancer(direction = Direction.N, color = Color.WHITE),
            (0, -5): Sprinter(direction = Direction.N, color = Color.WHITE),
            (1, -5): Lancer(direction = Direction.N, color = Color.WHITE),
            (2, -5): Sprinter(direction = Direction.N, color = Color.WHITE),
            
            (-3, 4): Kicker(direction = Direction.S, color = Color.BLACK),
            (-2, 4): Blocker(direction = Direction.E, color = Color.BLACK),
            (-1, 4): Kicker(direction = Direction.S, color = Color.BLACK),
            (0, 4): Crusher(direction = Direction.S, color = Color.BLACK),
            (1, 4): Kicker(direction = Direction.S, color = Color.BLACK),
            (2, 4): Blocker(direction = Direction.S, color = Color.BLACK),
            (3, 4): Kicker(direction = Direction.S, color = Color.BLACK),
            (-2, 5): Sprinter(direction = Direction.S, color = Color.BLACK),
            (-1, 5): Lancer(direction = Direction.S, color = Color.BLACK),
            (0, 5): Sprinter(direction = Direction.S, color = Color.BLACK),
            (1, 5): Lancer(direction = Direction.S, color = Color.BLACK),
            (2, 5): Sprinter(direction = Direction.S, color = Color.BLACK),
        }

    def move_piece(self, guid:int, dest:tuple[int, int]) -> None:
        pos, piece = self.get_by_guid(guid)
        
        if dest not in self.get_legalmoves(pos):
            raise ValueError(f"{dest} not a valid move for piece at {pos}")
        
        self._map[dest] = self._map.pop(pos)
    
    def turn_piece(self, guid:int, direction:Direction) -> None:
        pos, piece = self.get_by_guid(guid)
        self._map[pos].direction = direction

    def attack_piece(self, guid:int, dest:tuple[int, int]) -> None:
        pos, piece = self.get_by_guid(guid)
        
        if dest not in self.get_attacks(pos):
            raise ValueError(f"{dest} not a valid attack for piece at {pos}")
        
        self._map[dest] = self._map.pop(pos)

class NetworkBoard(Board):
    
    def __init__(self, socket):
        #TODO
        raise NotImplementedError("NetworkBoard not yet implemented")
    
    def move_piece(self, guid:int, dest:tuple[int, int]) -> None:
        #TODO
        raise NotImplementedError("NetworkBoard.move_piece not yet implemented")
    
    def turn_piece(self, guid:int, direction:Direction) -> None:
        #TODO
        raise NotImplementedError("NetworkBoard.turn_piece not yet implemented")
    
    def attack_piece(self, guid:int, dest:tuple[int, int]) -> None:
        #TODO
        raise NotImplementedError("NetworkBoard.attack_piece not yet implemented")