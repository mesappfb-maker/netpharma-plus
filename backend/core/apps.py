from django.apps import AppConfig
from django.db.backends.signals import connection_created


def _reglages_sqlite(sender, connection, **_kwargs):
    """WAL et délai d'attente : le serveur local est tué quand la caisse se ferme.

    Le shell Tauri n'a pas de signal propre à envoyer à waitress sur Windows ; l'arrêt coupe
    donc le processus. Avec le journal « delete », une coupure pendant une écriture pouvait
    laisser la base dans un état que le démarrage suivant doit réparer — voire la perdre. WAL
    rend la reprise automatique, et ``busy_timeout`` évite un « database is locked » quand
    plusieurs caisses du réseau encaissent en même temps.
    """
    if connection.vendor != "sqlite":
        return
    cursor = connection.cursor()
    cursor.execute("PRAGMA journal_mode=WAL;")
    cursor.execute("PRAGMA synchronous=NORMAL;")
    cursor.execute("PRAGMA busy_timeout=5000;")


class CoreConfig(AppConfig):
    name = "core"

    def ready(self):
        connection_created.connect(_reglages_sqlite)
