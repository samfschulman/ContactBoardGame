import pygame
from classes import *
from pygame.locals import *

class PieceSprite(pygame.sprite.Sprite):
    
    
    def __init__(self):
        super().__init__()

pygame.init()

HEIGHT = 450
WIDTH = 400
FPS = 60

FramePerSec = pygame.time.Clock()

displaysurface = pygame.display.set_mode((WIDTH, HEIGHT))
pygame.display.set_caption("Contact")