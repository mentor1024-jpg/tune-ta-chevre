# Tune ta chèvre

Outil de réglage Betaflight dans le navigateur : on dépose un log Blackbox et le CLI, il propose des PIDs, filtres et rates.

## Mise en ligne

Chaque envoi sur la branche `main` reconstruit la page (`build.sh` assemble `src/` dans `dist/index.html`) et la publie sur GitHub Pages, en HTTPS (nécessaire pour la connexion USB).

## Version

Le numéro affiché en bas de page vient du fichier `VERSION`.

## Compteur de visites

Le fichier `goatcounter.txt` contient le code du compte GoatCounter (sans cookies, sans Google). Vide ou absent : aucun compteur.
