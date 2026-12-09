# Go-Port von Ariel

## Ziel

Ariel läuft seit Version 1.0.0 standardmäßig als Go-Binary. Der Server und der
statische Export verwenden denselben Go-Kern. Das vorhandene Frontend bleibt
unverändert und wird in das Binary eingebettet. Die TypeScript-Version bleibt
als Referenz und für Paritätstests erhalten.

Das Binary heißt `ariel`. Es unterstützt die gleichen Aufrufe wie die
Node-Version:

```bash
ariel [path]
ariel render <output> [path]
```

## Entscheidungen

- **Markdown:** goldmark mit GFM-Erweiterungen. Syntax-Highlighting mit chroma.
- **MDX:** Der Go-Server verwendet den vorhandenen MDX- und React-Renderer über
  einen persistenten Node-Hilfsprozess. Dadurch funktionieren Komponenten,
  lokale Imports, Assets und Frontmatter exakt wie in der TypeScript-Version.
- **Frontend:** Kein Solid-Umbau. Der vorhandene Client bleibt Vanilla JS. Ein
  Frameworkwechsel wäre ein getrenntes Projekt ohne funktionalen Gewinn.
- **Abhängigkeiten:** goldmark, chroma, yaml.v3, fsnotify und urfave/cli. Der
  HTTP-Server verwendet die Standardbibliothek. MDX, Elements-Bundling, Queries
  und Browser-Login benötigen Node als Laufzeit für die JavaScript-Funktionen.
- **Git-Filter:** Wie in der Node-Version über `git check-ignore`. Das gilt für
  `.gitignore`, globale Excludes und die Git-Konfiguration.
- **API-Vertrag:** Die JSON-Strukturen bleiben kompatibel. Dadurch funktionieren
  Client, Suche, Navigation und Export ohne Änderungen am JavaScript.

## Architektur

```text
go.mod
cmd/ariel/                 CLI, Serverstart und Exportkommando
internal/docs/types.go           SiteData, PageData, DocNode
internal/docs/tree.go            Dateibaum und .order
internal/docs/git.go             Git-Ignore-Filter
internal/docs/bridge.go          Persistenter Node-Hilfsprozess
scripts/go-bridge.mjs      MDX, Elements, Queries und Login
internal/docs/frontmatter.go     YAML und Quellzeilenabbildung
internal/docs/markdown.go        goldmark, chroma und Überschriften
internal/docs/html.go            HTML-Nachbearbeitung, Links, Assets und TOC
internal/docs/admonitions.go     GitHub-Admonitions
internal/docs/search.go          Suchdokumente
internal/docs/server.go          HTTP-API und statische Assets
internal/docs/export_static.go   Einzeldatei-Export und Mermaid-Cache
internal/client/           Eingebetteter, gebauter Client und Logo
npm/docs-renderer.mjs      npx-Launcher mit Release-Download
.github/workflows/         GitVersion, Tests und Release-Binaries
```

Der Client wird mit `npm run build` gebaut. Die Ergebnisse liegen in `dist/` und
im versionierten `internal/client/`-Verzeichnis. `go:embed` verwendet Letzteres,
damit `go install` ohne npm-Build kompilieren kann. `make go` baut das Binary
direkt.

## HTTP-API

Der Go-Server implementiert diese Endpunkte zuerst:

- `GET /api/site`
- `GET /api/page/<route>` mit `site`, `page` und `resolvedRoutePath`
- `GET /api/page-processed/<route>` mit annotierten Links
- `GET /api/search-index`
- Vollständige Review-Endpunkte einschließlich PNG-Uploads und Markdown
- `GET /api/query/<name>` und `POST /api/login/<service>` mit Loopback-Schutz
- `GET /api/reload` mit SSE bei aktiviertem `--watcher`
- `GET /assets/*`, `GET /docs-assets/*` und `GET /review-assets/*`
- SPA-Fallback für alle übrigen GET-Routen

## Rendering-Regeln

- Frontmatter mit `title`, `previous` und `next` aus YAML.
- Überschriften erhalten IDs und werden von einem Link umschlossen.
- Links auf `.md`- und `.mdx`-Dateien werden zu Routen.
- Relative Bild- und Asset-Pfade werden zu `/docs-assets/...`.
- Mermaid-Codeblöcke werden zu `<pre class="mermaid">`.
- GitHub-Admonitions erhalten die vorhandenen CSS-Klassen.
- Tabellen, Task-Listen, Strikethrough und Autolinks kommen aus GFM.
- Der Export bettet Seiten, Suchindex, CSS, JavaScript, Logo und lokale Assets
  ein. Mermaid wird wie bisher heruntergeladen und im Cache abgelegt.

## Phasen

### Phase 1: Kern — abgeschlossen

- Go-Modul und eingebettete Assets
- Dateibaum, Exclude-Filter und `-g/--git`
- Markdown-Rendering und Suchindex
- Server und statischer Export
- Go-Tests für Baum, Rendering, Filter und Export
- Browserprüfung von Server und Export
- Ausführbare Paritätsprüfung zwischen Node- und Go-Export

### Phase 2: Serverfunktionen — abgeschlossen

- Live-Reload mit Dateiwächter und SSE
- Review-Endpunkte und Markdown-Export der Kommentare
- Bildschirmfotos unter `.ariel/shots/`

### Phase 3: Queries und Login — abgeschlossen

- Konfiguration und Ausführung benannter Queries
- Loopback-Schutz der Endpunkte
- Browser-Login und Cookie-Sessions

### Phase 4: MDX — abgeschlossen

Die Entscheidung fiel auf den vorhandenen Node-Renderer hinter einer kleinen
JSON-Lines-Schnittstelle. Sie ist die einzige Option mit exakter React- und
MDX-Parität, ohne einen JavaScript-Interpreter in Go nachzubauen.

### Phase 5: Ablösung

- Featurevergleich gegen die TypeScript-Tests
- Paketierung und Veröffentlichung des Go-Binary
- Entfernung der TypeScript-Version erst nach vollständiger Abdeckung der
  benötigten Funktionen

## Paritätsmessung

Die Parität wird mit `npm run parity` gemessen. Das Skript baut beide Versionen,
rendert dieselben Fixtures und vergleicht die eingebetteten `__DOCS_DATA__`-Daten.
Roh-HTML ist kein geeigneter Vergleich, weil Shiki und chroma unterschiedliche
Markup-Strukturen für Code erzeugen.

Der Vergleich umfasst:

- Seitenrouten, Seitenzahl und Startseite
- Baumstruktur, Titel und Reihenfolge
- Frontmatter-Navigation und Überschriftenanker
- Normalisierten Text der Seiten und des Suchindex
- Mermaid-Blöcke, Admonitions und Tabellen
- Zahl und Ziele eingebetteter Assets
- Fehlerfälle wie fehlende Seiten und Git-Filter

Jede Abweichung wird mit Fixture, Route und Feld ausgegeben. Das Skript endet mit
Fehlercode 1, sobald eine Abweichung besteht. MDX-Komponenten gehören seit der
Node-Brücke zum normalen, bestehenden Paritätsvergleich.

Die Prüfung enthält mindestens diese Fixtures:

- Verschachtelte Dokumentation mit `.order` und Frontmatter
- GFM, Code, Mermaid, Admonitions, Bilder und Ankerlinks
- Exclude-Muster und Git-Ignores
- Eine MDX-Seite ohne Komponenten und eine mit Komponenten
- Das reale `docs/`-Verzeichnis dieses Repositorys

## Verifikation

- `go test ./...`
- `go build -o bin/ariel ./cmd/ariel`
- `npm run parity`
- Server gegen das vorhandene `docs/`-Verzeichnis
- Export und anschließender Aufruf über `file://`

## Status

Die Phasen 1 bis 4 sind abgeschlossen. Der Go-Server und der Go-Export laufen
mit Markdown und MDX ohne Konsolenfehler. Review, Live-Reload, Queries und
Login sind angebunden. Die Paritätsprüfung vergleicht alle sechs Fixture-Gruppen
erfolgreich, einschließlich des vollständigen `docs/`-Exports.

Phase 5 ist vorbereitet. GitVersion und der Release-Workflow bauen die
Plattform-Binaries und Prüfsummen. Der npx-Launcher lädt sie und die Go-Module
enthalten alle für `go install` benötigten Client-Assets. Die TypeScript-CLI ist
nicht mehr der Standard.

Für die JavaScript-Funktionen bleibt Node eine Laufzeitabhängigkeit. Die
Brücke sucht `dist/go-bridge.mjs` im Repository, in der globalen npm-Installation
oder verwendet den expliziten Pfad aus `ARIEL_BRIDGE`.
