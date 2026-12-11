# Template Zabbix - Harbor

Template Zabbix **8.0** pour superviser une instance Harbor, ses composants et les quotas de ses projets.

La supervision est effectuée à distance par le serveur ou proxy Zabbix via l'API de santé et les métriques natives de l'exporter Harbor. Aucun agent, script de collecte ou serveur Prometheus à installer.

La présentation du dépôt et du dashboard reprend celle de [Zabbix-Galera](https://github.com/Sorway/Zabbix-Galera) : README en français, tableaux de configuration, deux lignes de tuiles et quatre graphes.

## Contenu du dépôt

| Fichier | Description |
| --- | --- |
| `templates/template.yaml` | Template à importer dans Zabbix 8.0, dashboard inclus. |
| `scripts/build-template.mjs` | Générateur du template avec UUID stables pour les mises à jour. |
| `tests/template.test.mjs` | Vérification du YAML, des références et des prétraitements JavaScript. |
| `tests/fixtures/` | Exemples de réponses Harbor utilisés par les tests. |

Seul `templates/template.yaml` est nécessaire à l'installation. Node.js sert uniquement à développer et vérifier le template.

## Éléments supervisés

| Composant | Contrôles |
| --- | --- |
| Harbor | Santé globale de l'API et de l'exporter, absence de données valides. |
| Composants découverts | État des composants retournés par `/api/v2.0/health`, par exemple Core, Registry, Database, Redis, Portal, Jobservice et Trivy lorsqu'il est présent. |
| Projets | Découverte automatique, nombre de dépôts et d'artefacts, espace consommé, quota et pourcentage utilisé. |
| Stockage | Somme des octets consommés par les projets. |
| Jobservice | Nombre de tâches en attente exposé par l'exporter et alerte si la file reste élevée. |

Les quotas illimités (`-1`) et les quotas nuls donnent `0 %` pour le calcul des alertes. La valeur brute du quota reste visible. Une métrique absente ou une réponse invalide ne doit pas être interprétée comme un état sain.

## Installation côté Harbor

### 1. Vérifier les prérequis

- Zabbix Server/Proxy et interface web **8.0**.
- Harbor **2.2 ou supérieur**, avec les métriques activées. Les séries disponibles varient selon la version et les composants installés.
- Accès réseau depuis le serveur ou proxy Zabbix aux deux URL configurées dans les macros.
- Pour HTTPS, certificat valide et autorité de certification approuvée par le serveur ou proxy Zabbix.

Le template utilise l'API de santé sans authentification et l'exporter natif. Aucun compte administrateur Harbor n'est nécessaire. Si un reverse proxy impose une authentification, la configurer dans les deux items HTTP concernés selon votre environnement.

### 2. Activer les métriques avec Docker Compose

Dans le fichier `harbor.yml` existant, activer la section suivante :

```yaml
metric:
  enabled: true
  port: 9090
  path: /metrics
```

Appliquer la modification en suivant la [procédure de reconfiguration Harbor](https://goharbor.io/docs/main/install-config/reconfigure-manage-lifecycle/). Cette opération doit être planifiée selon vos contraintes de disponibilité.

Exemple d'endpoint pour `{$HARBOR.METRICS.URL}` :

```text
http://harbor.example.com:9090/metrics
```

Limiter l'accès au port des métriques au serveur ou proxy Zabbix : l'exporter expose notamment les noms des projets privés.

### 3. Activer les métriques avec Kubernetes / Helm

Dans les valeurs du chart Harbor :

```yaml
metrics:
  enabled: true
```

Appliquer ce réglage via votre procédure habituelle de mise à jour Helm. Un `ServiceMonitor` n'est pas nécessaire pour Zabbix.

Identifier le Service de l'exporter et son port :

```bash
kubectl -n harbor get svc
kubectl -n harbor get svc <service-exporter> -o yaml
```

Renseigner son URL complète dans `{$HARBOR.METRICS.URL}`. Exemple à adapter à la release, au namespace et au port effectivement exposé :

```text
http://<service-exporter>.harbor.svc.cluster.local:8001/metrics
```

Cette adresse nécessite un serveur ou proxy Zabbix qui peut résoudre et joindre les Services du cluster. Pour une collecte extérieure, prévoir une exposition privée accessible à Zabbix.

## Tests de collecte

Exécuter ces commandes depuis le serveur ou proxy Zabbix :

```bash
curl --fail --show-error --silent https://harbor.example.com/api/v2.0/health
curl --fail --show-error --silent http://harbor.example.com:9090/metrics
```

La première réponse doit contenir `status` et un tableau `components`. La seconde doit être du texte au format Prometheus et contenir notamment `harbor_health`.

Pour une autorité de certification interne, installer sa chaîne dans le magasin de confiance du serveur/proxy, puis refaire les tests. Les vérifications TLS sont activées dans les items HTTP.

## Import dans Zabbix

1. Aller dans `Data collection` > `Templates` > `Import`.
2. Importer `templates/template.yaml`.
3. Créer un host représentant l'instance Harbor, puis lui lier `Template Harbor by HTTP`.
4. Renseigner les macros d'URL sur ce host. Aucune interface agent n'est nécessaire.
5. Attendre la collecte et les découvertes automatiques, puis consulter `Latest data`, les règles de découverte et le dashboard du host.

| Macro | Valeur par défaut / configuration |
| --- | --- |
| `{$HARBOR.URL}` | `https://harbor.example.com` — URL publique, sans `/` final. |
| `{$HARBOR.METRICS.URL}` | `http://harbor.example.com:9090/metrics` — URL complète de l'exporter. |
| `{$HARBOR.INTERVAL}` | `1m` — fréquence des deux collectes HTTP. |
| `{$HARBOR.TIMEOUT}` | `10s` — délai maximal d'une requête. |
| `{$HARBOR.NODATA}` | `5m` — délai avant alerte d'absence de données valides. À garder supérieur à l'intervalle de collecte. |
| `{$HARBOR.QUOTA.WARN}` | `80` — seuil d'avertissement de quota, en %. |
| `{$HARBOR.QUOTA.CRIT}` | `90` — seuil critique de quota, en %, supérieur au seuil d'avertissement. |
| `{$HARBOR.QUEUE.MAX}` | `100` — seuil du nombre de tâches en attente. |
| `{$HARBOR.PROJECT.MATCHES}` | `.*` — expression régulière des projets à découvrir. |

Les seuils sont dépassés lorsque la valeur est **strictement supérieure** à la macro. Les alertes de santé utilisent une fenêtre de 3 minutes, les quotas 5 minutes et la file de tâches 10 minutes. Ces fenêtres évaluent les échantillons disponibles ; elles n'imposent pas un délai initial complet après l'import.

Le filtre de projets agit sur la découverte et les items par projet ; les totaux de l'instance conservent tous les projets de l'exporter.

## Dashboard inclus

Le template contient un dashboard prêt à l'emploi :

```text
Harbor overview
```

Il est importé avec le template et apparaît comme dashboard de template sur chaque host qui utilise ce template.

| Widget | Description |
| --- | --- |
| Ligne statut | Santé globale, santé exporter, Core, Registry, Database et Redis. |
| Ligne indicateurs | Projets, dépôts, artefacts, stockage consommé, tâches en attente et composants dégradés. |
| Graphes Harbor | Évolution du stockage consommé, des dépôts, des artefacts et de la file de tâches. |
| Graphes par projet | Graphe de stockage créé automatiquement pour chaque projet découvert, disponible sur le host. |

Les tuiles de statut utilisent les mêmes couleurs que le template Galera : rouge `E58F8F` pour `DOWN`, vert `7BC99A` pour `UP`. Les seuils de couleur sont fixes ; les seuils d'alerte utilisent les macros.

## Alertes et découverte automatique

| Alerte | Condition |
| --- | --- |
| Santé globale dégradée | L'API retourne un état global `unhealthy` sur les échantillons de la fenêtre. |
| Exporter dégradé | `harbor_health` vaut `0` sur les échantillons de la fenêtre. |
| Composant indisponible | Un composant découvert retourne `unhealthy`. |
| Absence de collecte | La santé API ou exporter ne fournit plus de valeur valide pendant `{$HARBOR.NODATA}`. |
| Composant disparu | Un composant précédemment découvert ne fournit plus d'état pendant `{$HARBOR.NODATA}`. |
| Quota élevé / critique | Pourcentage utilisé supérieur au seuil sur les échantillons de la fenêtre de 5 minutes. L'alerte critique masque l'avertissement. |
| File de tâches élevée | Nombre de tâches supérieur au seuil sur les échantillons de la fenêtre de 10 minutes. |

Les composants disparus sont désactivés après 1 heure pour permettre l'alerte d'absence de données. Les projets disparus sont désactivés immédiatement. Les objets perdus sont supprimés après 7 jours. Une suppression volontaire de composant peut donc produire temporairement une alerte.

## Adapter la configuration

Pour limiter la découverte à certains projets, modifier `{$HARBOR.PROJECT.MATCHES}` :

```text
^(production|infrastructure)$
```

Lier le template une fois par instance Harbor. Utiliser un endpoint d'exporter direct : une agrégation de plusieurs réplicas pourrait compter plusieurs fois les mêmes projets.

Le stockage affiché correspond à l'usage des quotas Harbor, pas à l'espace libre du disque ni à l'occupation physique du stockage objet. Compléter avec les templates système, PostgreSQL, Redis ou Kubernetes adaptés à l'infrastructure.

Ce template ne collecte pas les résultats détaillés des scans de vulnérabilités, des réplications ou du garbage collection. Il collecte la santé des services et la taille de file fournie par l'exporter.

Si une série n'existe pas dans votre version de Harbor, l'item correspondant peut être `Not supported`. Vérifier son erreur de prétraitement et la réponse brute de `/metrics`. Sur une instance sans projet ou sans tâche, certaines familles de métriques peuvent ne pas être exposées. Les quatre tuiles fixes des composants supposent les noms standard ; la découverte prend en charge les autres composants retournés par l'API.

## Validation du template

Pour régénérer et vérifier le template avec Node.js 22 ou supérieur :

```bash
npm ci
npm run build
npm test
```

Les tests vérifient la version d'export, les UUID, les références des items et du dashboard, les macros, la disposition des widgets et les prétraitements JavaScript sur des données de test : état dégradé, réponses invalides, découverte et quotas limités, illimités ou absents.

Ces vérifications locales ne remplacent pas un import et un essai sur une instance Zabbix 8.0 reliée à Harbor. Le moteur natif de prétraitement Prometheus et le rendu effectif du dashboard doivent être vérifiés lors de cette recette.

## Références

- [Harbor : métriques natives](https://goharbor.io/docs/main/administration/metrics/)
- [Harbor : définition de l'API v2.0](https://github.com/goharbor/harbor/blob/main/api/v2.0/swagger.yaml)
- [Harbor Helm : paramètres de configuration](https://github.com/goharbor/harbor-helm/blob/main/values.yaml)
- [Zabbix 8.0 : collecte Prometheus](https://www.zabbix.com/documentation/8.0/en/manual/config/items/itemtypes/http/prometheus)
- [Zabbix 8.0 : template HTTP officiel de référence](https://github.com/zabbix/zabbix/blob/release/8.0/templates/app/nginx_http/template_app_nginx_http.yaml)
- [Présentation d'origine : Zabbix-Galera](https://github.com/Sorway/Zabbix-Galera)
