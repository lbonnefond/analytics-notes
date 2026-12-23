# Analyse des PV de semestre — Licence

Application web d'analyse des procès-verbaux de semestre (relevés de notes au format
`APO_PVLxSyPARCOURS.xlsx`) pour les jurys de Licence.

- **Application** : https://jury.inscog.eu/
- **Dépôt** : https://github.com/lbonnefond/analytics-notes

## Description

L'application lit un ou plusieurs fichiers de PV de semestre, calcule les statistiques
du semestre et par matière (UE) / épreuve, et produit une page d'analyse interactive :

- **1 fichier** → analyse d'un parcours (vue unitaire)
- **plusieurs fichiers** → vue globale multi-parcours (comparatif, matières partagées /
  spécifiques, consolidation des listes jury)

Une **liste de redoublants** (optionnelle, commune à tous les parcours) peut être fournie
pour isoler leurs résultats.

## Fonctionnalités

### Vue unitaire (1 parcours)
- Indicateurs du semestre : effectif, ADM / AJ / DEF (N et %), moyenne, médiane, écart-type, moyenne des admis
- Distribution de la note de semestre (histogramme interactif avec lignes moyenne / médiane / ±σ), bascule tous / admis / redoublants
- Matières (UE) : cartes récapitulatives + détail (distribution de la matière et de ses épreuves, répartition des mentions ACQ / NACQ / DEF / ABJ / ABI)
- Statistiques par UE (portage fidèle du script Python d'origine)
- Coloration des valeurs (ACQ %, écart-type) avec seuils paramétrables
- Listes « jury » : défaillants avec absences (DIS / ABJ / ABI), notes de UE entre 9,95 et 10, notes de semestre entre 9,95 et 10
- Fiche étudiant (recherche par nom / prénom / n°) pour la discussion en jury
- Exports CSV et ZIP

### Vue globale (multi-parcours)
- Indicateurs combinés, réussite par parcours
- Distribution de la note de semestre par parcours (effectifs bruts / normalisé)
- Matières partagées (≥ 2 parcours) vs matières spécifiques, avec statistiques combinées
  (matching par les 4 derniers caractères du code UE par défaut)
- Analyse détaillée par matière (commune ou spécifique)
- Redoublants par parcours
- Listes jury consolidées (onglets par parcours)
- Contrôles du PV provisoire (anomalies détectées, masquables)

## Comment ça marche

1. Téléversez un ou plusieurs fichiers `.xlsx` (ajout un par un ou par lot) et,
   éventuellement, la liste des redoublants (fichier Excel/CSV ou saisie manuelle).
2. Le serveur lit les fichiers, calcule l'analyse, puis **supprime les fichiers sources**.
3. L'analyse est accessible **24 h** via un lien unique (aucune base de données).

## Installation locale

Prérequis : PHP ≥ 8.0, Composer.

```bash
composer install
php -S localhost:8000 -t public
```

Ouvrir http://localhost:8000 et déposer un fichier `APO_*.xlsx`.

> Chart.js est utilisé en local (`public/assets/libs/chart.umd.js`) — aucun CDN.

## Déploiement (shared host)

- Docroot = `public/` ; le dossier `storage/` reste hors du docroot.
- `public/.user.ini` ajuste les limites PHP (`upload_max_filesize`, `memory_limit`, …) — à caler sur le hébergeur.
- Aucune base de données : traitement en mémoire, accès via lien token aléatoire (24 h).
- Le `.xlsx` source est supprimé après traitement ; l'analyse JSON reste 24 h dans `storage/` puis est nettoyée au prochain upload.
- Aucune authentification en l'état : pour un usage interne (accès restreint / lien communiqué au jury). Prévoir un accès protégé avant tout déploiement public.

## Structure du projet

```
analytics-notes/
├── composer.json
├── .gitignore
├── README.md
├── src/
│   ├── StatsCalculator.php      # statistiques (moyenne, médiane, écart-type, histogramme)
│   ├── ApofileParser.php        # lecture du format APO + extraction
│   ├── RedoublantsLoader.php    # lecture de la liste des redoublants
│   └── GlobalAggregator.php     # agrégation multi-parcours (vue globale)
├── public/                      # docroot
│   ├── index.php                # page d'upload
│   ├── analyse.php              # analyse unitaire (1 parcours)
│   ├── global.php               # vue globale multi-parcours
│   ├── .user.ini                # limites PHP (shared host)
│   ├── api/
│   │   ├── upload.php           # upload + analyse → token
│   │   ├── upload_multi.php     # upload multi-parcours → token
│   │   ├── analyse.php          # JSON de l'analyse
│   │   └── export.php           # exports CSV / ZIP
│   └── assets/
│       ├── css/app.css
│       ├── js/app.js            # rendu de l'analyse unitaire
│       ├── js/global.js         # rendu de la vue globale
│       └── libs/chart.umd.js    # Chart.js (local)
└── storage/                     # analyses éphémères (24 h), hors docroot
```

## Confidentialité

- Aucune base de données ; les fichiers sources sont supprimés après traitement.
- L'analyse (noms, prénoms, notes) reste accessible 24 h via un lien unique, puis est
  nettoyée au prochain upload.
- Les noms et prénoms sont conservés dans les listes « jury » (absences, matières à
  corriger) pour la discussion en jury.

## Statistiques

Les statistiques (effectif, admis ≥ 10, écart-type échantillonnal, arrondi 2 décimales)
reproduisent fidèlement le script Python d'origine. Toute modification de définition se
fait dans `src/StatsCalculator.php`.
