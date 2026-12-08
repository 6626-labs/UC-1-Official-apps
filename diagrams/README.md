# Diagrams

Two kinds of document: Mermaid text diagrams (26 starting types) and a
drag-and-drop canvas. Stored on the device with the last 20 versions.

Mermaid (`mermaid/SOURCE.txt`) runs in a sealed frame: `/renderer` is served
with `sandbox allow-scripts` and `default-src 'none'`, so it has no origin, no
network and no cookies. Its SVG is only ever shown through `<img>`.

    go test ./diagrams && (cd diagrams && node --test model.test.mjs)

Not built yet (see DESIGN.md): visual editing of Mermaid diagrams, swimlane
containers, CSV import, ZIP export, linking into Docs and Slides, PlantUML,
Graphviz, draw.io import.
