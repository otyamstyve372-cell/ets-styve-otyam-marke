# ETS STYVE OTYAM ET FILS MARKET — MVP

## Contenu
- Application web adaptée aux écrans Android.
- API Node.js / Express.
- Base PostgreSQL.
- Inscription et connexion (client, commerçant, livreur).
- Publication et consultation des produits.
- Création de commandes avec contrôle du stock.
- Frais de livraison configurables par ville/quartier (administration).
- Commission de 150 FCFA affectée aux commandes marquées « delivered » par un administrateur.
- Aucun paiement réel activé.

## Lancer en local
1. Installer Node.js 20 ou supérieur et PostgreSQL.
2. Copier `.env.example` vers `.env`, puis renseigner `DATABASE_URL` et `JWT_SECRET`.
3. Exécuter `npm install`, puis `npm start`.
4. Ouvrir `http://localhost:3000`.

## Déploiement Render
1. Envoyer ce dossier dans un dépôt GitHub privé.
2. Créer une base PostgreSQL adaptée à la production.
3. Créer un Web Service Render relié au dépôt.
4. Build command : `npm install`; Start command : `npm start`.
5. Ajouter `DATABASE_URL` et `JWT_SECRET` dans les variables d'environnement.
6. Ne pas utiliser une base temporaire gratuite pour de vraies commandes commerciales.

## Important avant une exploitation réelle
Ce dépôt est un squelette MVP de départ, pas une application prête pour la production.
Il faut encore ajouter : création du premier compte administrateur de façon sécurisée,
contrôles d'accès détaillés par commande, validation renforcée des entrées, limitation
des tentatives de connexion, journalisation, sauvegardes, politique de confidentialité,
conditions de vente, tests et audit de sécurité. Les paiements Orange Money et MTN
Mobile Money restent désactivés.
