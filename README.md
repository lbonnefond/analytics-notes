# Analyse des PV de semestre — Licence

Application web d'analyse des procès-verbaux de semestre (relevés de notes au format
`APO_PVLxSyPARCOURS.xlsx`) pour les jurys de Licence.

## Description

L'application lit un ou plusieurs fichiers de PV de semestre, calcule les statistiques
du semestre et par matière (UE) / épreuve, et produit une page d'analyse interactive :

- **1 fichier** → analyse d'un parcours (vue unitaire)
- **plusieurs fichiers** → vue globale multi-parcours (comparatif, matières partagées /
  spécifiques, consolidation des listes jury)

Un ou plusieurs **fichiers MCC (référentiels de matières et contrôle)** peuvent être
jointez pour recalculer les notes selon les règles du jury (appariement des épreuves,
règles ABI / ABJ / DIS, option « valider UE »).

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
- Légende des codes (SC / AC / DIS / ABI / ABJ) accessible depuis la barre d'outils
- Exports : **statistiques en PDF** (KPIs, histogramme, stats par UE — PV finalisés),
  **modifications jury en CSV** (simulations, pour saisie APOGEE), exports CSV et ZIP

### Recalcul MCC (PV + référentiel)

- Appariement des épreuves du PV avec celles du référentiel (par code, puis par intitulé)
- Validation / correction manuelle des appariements (type AC / SC, coefficient, libellé)
- Toggle « PV original / Notes recalculées » : colonnes parallèles sur toute la page
- Règles de calcul : ABI / ABJ sur AC → UE en défaut ; ABI sur SC → note 0 ; ABJ sur SC →
  épreuve exclue ; DIS → exclue ; note unique résiduale → DEF ; ECTS UE = Σ coefficients
- **Simulation jury** (mode recalcul, sur la fiche étudiant) : saisie de notes ou mentions
  par épreuve, option « valider UE » (cas liminaires uniquement, moyenne entre 9,95 et 10,
  relevé au pas de 0,001 pour atteindre exactement 10,000), recalcul en direct, valeurs
  simulées signalées « (sim) », statuts NACQ / AJ

### Vue globale (multi-parcours)

- Indicateurs combinés, réussite par parcours
- Distribution de la note de semestre par parcours (effectifs bruts / normalisé)
- Matières partagées (≥ 2 parcours) vs matières spécifiques, avec statistiques combinées
  (matching par les 4 derniers caractères du code UE par défaut)
- Analyse détaillée par matière (commune ou spécifique)
- Redoublants par parcours
- Listes jury consolidées (onglets par parcours)
- Contrôles du PV provisoire (anomalies détectées, masquables)
- Rattachement explicite de chaque MCC / référentiel à un parcours (un parcours peut
  recevoir deux MCC : les deux servent à l'appariement)

## Comment ça marche

1. Téléversez un ou plusieurs fichiers `.xlsx` (ajout un par un ou par lot), éventuellement
   les MCC / référentiels, et la liste des redoublants (fichier Excel/CSV ou saisie manuelle).
2. Le serveur lit les fichiers, calcule l'analyse, puis **supprime les fichiers sources**.
3. L'analyse est accessible **24 h** via un lien unique (aucune base de données).
4. Pour le débogage technique, ajouter `?debug=1` à l'URL expose les données de l'analyse
   dans la console navigateur (`APO_DATA`, `APO_SIMU`) — sans effet sur le rendu.

## Installation locale

Prérequis : PHP ≥ 8.0 (extensions GD et mbstring), Composer.

```bash
composer install
php -S localhost:8000 -t public
```

Ouvrir http://localhost:8000 et déposer un fichier `APO_*.xlsx`.

> Chart.js est utilisé en local (`public/assets/libs/chart.umd.js`) — aucun CDN.
> Dompdf (génération des PDF de statistiques) est installé via Composer (`vendor/`).

## Déploiement (shared host)

- Docroot = `public/` ; le dossier `storage/` reste hors du docroot.
- `public/.user.ini` ajuste les limites PHP (`upload_max_filesize`, `memory_limit`, …) — à caler sur l'hébergeur.
- Aucune base de données : traitement en mémoire, accès via lien token aléatoire (24 h).
- Le `.xlsx` source est supprimé après traitement ; l'analyse JSON reste 24 h dans `storage/` puis est nettoyée au prochain upload.
- **`vendor/` n'est pas versionné** (`.gitignore`) : après un `git pull` sur le serveur,
  transférer le dossier `vendor/` depuis le poste de développement (scp) — sans lui,
  l'export PDF (Dompdf) échoue.
- Vérifier que l'extension **GD** est active sur l'hébergeur (histogramme du PDF de
  statistiques ; sans GD, le PDF est produit sans graphique).
- Aucune authentification en l'état : pour un usage interne (accès restreint / lien communiqué au jury). Prévoir un accès protégé avant tout déploiement public.

## Structure du projet

```
analytics-notes/
├── composer.json / composer.lock
├── .gitignore
├── README.md
├── src/
│   ├── StatsCalculator.php      # statistiques (moyenne, médiane, écart-type, histogramme)
│   ├── ApofileParser.php        # lecture du format APO + extraction
│   ├── RedoublantsLoader.php    # lecture de la liste des redoublants
│   ├── GlobalAggregator.php     # agrégation multi-parcours (vue globale)
│   ├── MccParser.php            # lecture des référentiels MCC
│   ├── MccMatcher.php           # appariement PV ↔ MCC (code / intitulé)
│   ├── NoteRecalculator.php     # règles de recalcul (ABI / ABJ / DIS, DEF, coefficients)
│   └── RecalculPipeline.php     # pipeline complet : appariement + recalcul + avertissements
├── public/                      # docroot
│   ├── index.php                # page d'upload (rattachement MCC ↔ parcours)
│   ├── analyse.php              # analyse unitaire (1 parcours)
│   ├── global.php               # vue globale multi-parcours
│   ├── .user.ini                # limites PHP (shared host)
│   ├── api/
│   │   ├── upload.php           # upload + analyse → token
│   │   ├── upload_multi.php     # upload multi-parcours → token
│   │   ├── analyse.php          # JSON de l'analyse
│   │   ├── export.php           # exports CSV / ZIP
│   │   └── export_stats.php     # statistiques du semestre en PDF (Dompdf)
│   └── assets/
│       ├── css/app.css
│       ├── js/app.js            # rendu de l'analyse unitaire (+ simulation jury)
│       ├── js/global.js         # rendu de la vue globale
│       └── libs/chart.umd.js    # Chart.js (local)
├── tests/                       # scripts de vérification (parser, recalculs, pipeline)
└── storage/                     # analyses éphémères (24 h), hors docroot
```

## Confidentialité

- Aucune base de données ; les fichiers sources sont supprimés après traitement.
- L'analyse (noms, prénoms, notes) reste accessible 24 h via un lien unique, puis est
  nettoyée au prochain upload.
- Les noms et prénoms sont conservés dans les listes « jury » (absences, matières à
  corriger) pour la discussion en jury.
- `storage/` est exclu du dépôt git : les données étudiants ne sont jamais versionnées.

## Statistiques

Les statistiques (effectif, admis ≥ 10, écart-type échantillonnal, arrondi 2 décimales)
reproduisent fidèlement le script Python d'origine. Toute modification de définition se
fait dans `src/StatsCalculator.php`.

Les notes affichées à 3 décimales proviennent du parsing du PV (ApofileParser) ; le
recalcul MCC et les simulations jury statuent sur la moyenne arrondie à 3 décimales
pour rester cohérents avec l'affichage.