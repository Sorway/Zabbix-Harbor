# Zabbix Harbor

[![Zabbix 8.0.x](https://img.shields.io/badge/Zabbix-8.0.x-D40000?style=for-the-badge&logo=zabbix&logoColor=white)](https://www.zabbix.com/)
[![Harbor 2.2+](https://img.shields.io/badge/Harbor-2.2%2B-60B932?style=for-the-badge&logo=harbor&logoColor=white)](https://goharbor.io/)
[![HTTP Agent](https://img.shields.io/badge/HTTP-Agent-0078D4?style=for-the-badge)](https://www.zabbix.com/documentation/8.0/en/manual/config/items/itemtypes/http)
[![Discovery LLD](https://img.shields.io/badge/Discovery-LLD-008080?style=for-the-badge)](https://www.zabbix.com/documentation/8.0/en/manual/discovery/low_level_discovery)
[![Template YAML](https://img.shields.io/badge/Template-YAML-64748B?style=for-the-badge&logo=yaml&logoColor=white)](templates/template.yaml)

Template pour superviser Harbor depuis Zabbix via l'API de santé et les métriques de l'exporter natif. La collecte est faite par le serveur ou proxy Zabbix, sans agent ni serveur Prometheus.

Le template cible Zabbix 8.0 et Harbor 2.2 ou supérieur, avec les métriques activées.

## Ce qui est collecté

- Santé de Harbor, de l'exporter et des composants retournés par l'API.
- Nombre de projets, de dépôts et d'artefacts.
- Stockage utilisé, quota et pourcentage utilisé par projet.
- Nombre de tâches en attente dans le Jobservice.

Les composants et les projets sont découverts automatiquement. Le dashboard `Harbor overview` regroupe les états, les compteurs et les graphes de l'instance. Un graphe de stockage est aussi créé pour chaque projet.

## Préparer Harbor

Le serveur ou proxy Zabbix doit pouvoir joindre ces deux endpoints :

```text
https://harbor.example.com/api/v2.0/health
http://harbor.example.com:9090/metrics
```

Pour une installation Docker Compose, activer les métriques dans `harbor.yml`, puis appliquer la modification avec la procédure de reconfiguration de votre installation :

```yaml
metric:
  enabled: true
  port: 9090
  path: /metrics
```

Avec le chart Helm Harbor, activer les métriques dans les valeurs du chart :

```yaml
metrics:
  enabled: true
```

Utiliser ensuite l'URL du Service de l'exporter accessible depuis Zabbix. Une adresse interne au cluster ne convient que si Zabbix peut la résoudre et la joindre.

Restreindre l'accès à l'exporter : ses métriques contiennent notamment les noms des projets privés.

## Importer le template

1. Dans Zabbix, ouvrir **Data collection → Templates → Import**.
2. Importer [templates/template.yaml](templates/template.yaml).
3. Lier **Template Harbor by HTTP** à l'hôte représentant Harbor. Aucune interface agent n'est nécessaire.
4. Renseigner `{$HARBOR.URL}` et `{$HARBOR.METRICS.URL}` dans les macros de l'hôte.
5. Vérifier les valeurs dans **Latest data**, puis ouvrir le dashboard **Harbor overview**.

### Macros

| Macro | Défaut | Usage |
| --- | --- | --- |
| `{$HARBOR.URL}` | `https://harbor.example.com` | URL de Harbor, sans `/` final. |
| `{$HARBOR.METRICS.URL}` | `http://harbor.example.com:9090/metrics` | URL complète de l'exporter. |
| `{$HARBOR.INTERVAL}` | `1m` | Intervalle de collecte. |
| `{$HARBOR.TIMEOUT}` | `10s` | Délai maximal par requête. |
| `{$HARBOR.NODATA}` | `5m` | Délai sans donnée de santé valide avant alerte. À garder supérieur à l'intervalle de collecte. |
| `{$HARBOR.QUOTA.WARN}` | `80` | Seuil de quota en avertissement, en %. |
| `{$HARBOR.QUOTA.CRIT}` | `90` | Seuil de quota critique, en %. Doit être supérieur au seuil d'avertissement. |
| `{$HARBOR.QUEUE.MAX}` | `100` | Seuil de tâches en attente. |
| `{$HARBOR.PROJECT.MATCHES}` | `.*` | Expression régulière des projets à découvrir. |

Par exemple, `^(production|infrastructure)$` limite la découverte à ces deux projets. Ce filtre ne change pas les totaux de l'instance.

## Alertes

| Condition | Fenêtre évaluée | Sévérité |
| --- | --- | --- |
| Service indisponible (réseau, DNS, TLS, timeout ou HTTP différent de 200) | Premier échec, contrôle toutes les `{$HARBOR.INTERVAL}` | High |
| Santé globale dégradée | 3 min | High |
| Exporter dégradé | 3 min | Warning |
| Composant indisponible | 3 min | High |
| Aucune donnée de santé API ou exporter | `{$HARBOR.NODATA}` | High |
| Aucune donnée de santé d'un composant découvert | `{$HARBOR.NODATA}` | Warning |
| Quota supérieur à `{$HARBOR.QUOTA.WARN}` | 5 min | Warning |
| Quota supérieur à `{$HARBOR.QUOTA.CRIT}` | 5 min | High |
| File de tâches supérieure à `{$HARBOR.QUEUE.MAX}` | 10 min | Warning |

Le scénario web `Harbor availability` vérifie `/api/v2.0/health` indépendamment du décodage JSON. Il déclenche `Harbor: service unavailable` dès le premier échec et rétablit l'état OK au prochain contrôle réussi. Une réponse HTTP 200 contenant des données de santé invalides reste couverte par `Harbor: no valid health data` après `{$HARBOR.NODATA}`. Les alertes d'absence de données peuvent aussi se déclencher pendant une indisponibilité prolongée.

Pour les alertes avec une fenêtre de valeurs, les conditions doivent être vraies sur tous les échantillons disponibles dans la fenêtre. Ces fenêtres ne garantissent donc pas un délai d'attente complet après l'import. L'alerte critique de quota masque l'avertissement.

Un quota illimité (`-1`) ou nul donne `0 %` pour le calcul des alertes. Sa valeur brute reste disponible.

## Vérifier la collecte

Depuis le serveur ou proxy Zabbix :

```bash
curl --fail --show-error --silent https://harbor.example.com/api/v2.0/health
curl --fail --show-error --silent http://harbor.example.com:9090/metrics
```

La réponse de santé doit contenir `status` et un tableau `components`. Les métriques doivent contenir `harbor_health`.

Les items HTTP et le scénario web vérifient les certificats TLS et ne suivent pas les redirections. Avec une autorité de certification interne, installer sa chaîne de confiance sur le serveur ou proxy Zabbix. Si un reverse proxy impose une authentification, la configurer sur les items `Harbor: get health` et `Harbor: get exporter metrics`, ainsi que sur le scénario web `Harbor availability`.

Si un item passe en `Not supported`, consulter son erreur de prétraitement et la réponse de l'exporter. Les séries exposées dépendent de la version de Harbor et des composants installés ; certaines peuvent être absentes sur une instance sans projet ou sans tâche. Une métrique absente n'est pas remplacée par zéro.

## Limites

- Le stockage correspond à l'usage des quotas Harbor, pas à l'espace disque libre ni à l'occupation physique du stockage objet.
- Utiliser un endpoint d'exporter direct par instance. Agréger plusieurs réplicas peut compter les mêmes projets plusieurs fois.
- Les résultats détaillés des scans, des réplications et du garbage collection ne sont pas collectés.
- Les quatre tuiles de composants du dashboard utilisent les noms `core`, `registry`, `database` et `redis`. Les autres composants sont suivis par la découverte.
- Un composant disparu est désactivé après une heure et peut déclencher une alerte entre-temps. Les objets perdus sont supprimés après sept jours.
