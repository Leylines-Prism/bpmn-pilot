# Sauvegarder la version Docker

[English version](backup.md)

BPMN Pilot ne se sauvegarde pas lui-même. Tout ce que garde le serveur tient dans un dossier de
l'hôte, ce qui rend une sauvegarde chiffrée simple avec des outils courants. Cette page porte sur
la version Docker ; la version en ligne ne garde rien sur un serveur (voir
[online-privacy.fr.md](online-privacy.fr.md)).

## Quoi sauvegarder

| Élément | Où | Remarques |
|---|---|---|
| Dossier de données | `BPMN_DATA_DIR` (`./bpmn-data` à côté du fichier compose par défaut) | `diagrams/` (Mes diagrammes, avec le fichier caché `.index.json` et le dossier `.versions/` des versions nommées) et `exports/`. Les fichiers cachés doivent en faire partie. |
| Réglages | le fichier `.env` à côté du fichier compose, et `mcp/.env` depuis le code source | Contient les clés d'API et `MCP_TOKEN` : à sauvegarder **chiffré uniquement**, ou garder ces secrets dans un gestionnaire de mots de passe. |
| Diagrammes gardés dans le navigateur | le navigateur de chaque utilisateur | Les diagrammes enregistrés « dans ce navigateur » n'atteignent jamais le serveur. Chacun les exporte (Exporter > .bpmn, ou un pack du projet) ou les enregistre sur le serveur. |

Les fichiers compose et les images n'ont pas besoin de sauvegarde : ils viennent du dépôt et du registre.

## Cohérence

Le serveur remplace un diagramme enregistré, une version ou un index de façon atomique (fichier
temporaire, puis renommage) : une copie prise pendant qu'il tourne ne contient jamais une mise à
jour à moitié faite. Un diagramme créé à cet instant précis peut être pris à moitié écrit. Pour un
instantané où l'index et les fichiers concordent exactement, arrêtez le serveur le temps de la
copie :

```sh
docker compose -f docker-compose.image.yml stop mcp
# copie ou sauvegarde du dossier de données
docker compose -f docker-compose.image.yml start mcp
```

## Sauvegarde chiffrée avec restic

[restic](https://restic.net) chiffre chaque sauvegarde (AES-256) avec un mot de passe que vous
gardez, déduplique, et écrit sur un disque local, un serveur SFTP ou un stockage objet (S3 et
compatibles).

```sh
# Une fois : créer le dépôt. Gardez le mot de passe hors de la machine sauvegardée.
export RESTIC_REPOSITORY=/mnt/backup/bpmn-pilot      # ou sftp:user@hote:/chemin, s3:https://...
export RESTIC_PASSWORD_FILE=/root/.restic-bpmn-pilot  # fichier lisible par root seulement
restic init

# À chaque sauvegarde (par exemple une tâche cron quotidienne ou un minuteur systemd)
restic backup /opt/bpmn-pilot/bpmn-data --tag bpmn-pilot
restic forget --tag bpmn-pilot --keep-daily 7 --keep-weekly 4 --keep-monthly 12 --prune

# De temps en temps : vérifier que le dépôt se relit
restic check
```

Remplacez `/opt/bpmn-pilot/bpmn-data` par le chemin absolu de votre `BPMN_DATA_DIR`.

## Restauration

```sh
docker compose -f docker-compose.image.yml stop mcp
restic snapshots --tag bpmn-pilot                     # choisir un instantané
restic restore <id-instantane> --target /tmp/restore
# remettre /tmp/restore/opt/bpmn-pilot/bpmn-data à la place du dossier de données, puis :
chown -R "${PUID:-1000}:${PGID:-1000}" /opt/bpmn-pilot/bpmn-data
docker compose -f docker-compose.image.yml start mcp
```

Une sauvegarde ne compte qu'une fois une restauration réussie : essayez-en une vers un autre dossier
après la mise en place.

## Sans restic

Tout outil qui chiffre avant que les données quittent la machine convient. Avec
[age](https://age-encryption.org) :

```sh
tar -C /opt/bpmn-pilot -czf - bpmn-data | age -r <cle-publique-destinataire> > bpmn-data-$(date +%F).tar.gz.age
# restauration
age -d -i <fichier-de-cle> bpmn-data-2026-01-31.tar.gz.age | tar -C /opt/bpmn-pilot -xzf -
```

## Quotas de stockage

`DIAGRAMS_MAX_COUNT`, `STORAGE_MAX_MB` et `EXPORTS_MAX_MB` plafonnent ce que le serveur accepte
(voir le README). Ils gardent le dossier de données, et donc les sauvegardes, dans une taille
connue. Au-delà d'un quota, le serveur refuse l'enregistrement avec un message et ne supprime
jamais rien.
