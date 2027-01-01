"""Identité du produit, déclarée à la fois par le lanceur et par l'API.

La caisse compare `product` dans /health/ avant de se connecter : sans ce repère, un port
laissé libre puis repris par une autre application du poste se fait passer pour notre
serveur, et l'échec de connexion ressemble à une panne de la caisse.
"""

PRODUCT = "netpharma"
LABEL = "NetPharma+"
VERSION = "1.1.3.1"
