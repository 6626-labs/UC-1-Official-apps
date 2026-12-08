// One small line drawing per starting point, on a 24 px grid. Drawn in
// currentColor (the accent) so they follow the shared style and dark mode.
// Classes: f = solid, s = soft fill, o = filled with the card colour.

const I = {
  // Written as text
  "Flowchart": `<rect x="7.5" y="1.5" width="9" height="4.5" rx="2.25"/><path d="M12 6v2.5"/><path d="M12 8.5l4 3.5-4 3.5-4-3.5z" class="s"/><path d="M12 15.5V18"/><rect x="7.5" y="18" width="9" height="4.5" rx="1"/><path d="M16 12h4.5v8.2h-4"/>`,
  "Decision tree": `<path d="M2 12l3.5-3.5L9 12l-3.5 3.5z" class="s"/><path d="M9 12h3M12 6v12M12 6h3M12 18h3"/><rect x="15" y="3.5" width="7" height="5" rx="1"/><rect x="15" y="15.5" width="7" height="5" rx="1"/>`,
  "Swimlanes": `<rect x="1.5" y="2.5" width="21" height="19" rx="2"/><path d="M1.5 9h21M1.5 15h21M6 2.5v19"/><rect x="8" y="4.2" width="4.5" height="3" rx=".8" class="f"/><path d="M12.5 5.7h3.2v4.4"/><rect x="13.5" y="10.5" width="4.5" height="3" rx=".8" class="f"/><path d="M18 12h1.8v4.4"/><rect x="16" y="16.8" width="4.5" height="3" rx=".8" class="f"/>`,
  "Sequence": `<rect x="1.5" y="1.5" width="7" height="4" rx="1" class="s"/><rect x="15.5" y="1.5" width="7" height="4" rx="1" class="s"/><path d="M5 5.5v17M19 5.5v17" stroke-dasharray="1.6 1.8"/><path d="M5 10h13M16 8l2 2-2 2"/><path d="M19 16.5H6M8 14.5l-2 2 2 2"/>`,
  "Class": `<rect x="7" y="1.5" width="10" height="9" rx="1"/><path d="M7 4.6h10M7 7.6h10"/><path d="M12 10.5l2 2.6h-4z" class="o"/><path d="M12 13.1V16M5 16h14M5 16v2.5M19 16v2.5"/><rect x="2" y="18.5" width="6" height="4" rx="1"/><rect x="16" y="18.5" width="6" height="4" rx="1"/>`,
  "State": `<circle cx="4.5" cy="6" r="2" class="f"/><path d="M6.5 6H10"/><rect x="10" y="3" width="11.5" height="6" rx="3" class="s"/><path d="M15.75 9v3.5"/><rect x="10" y="12.5" width="11.5" height="6" rx="3"/><path d="M10 15.5H7.2"/><circle cx="4.5" cy="15.5" r="2.6"/><circle cx="4.5" cy="15.5" r="1.2" class="f"/>`,
  "Entity relationship": `<rect x="1.5" y="2.5" width="8.5" height="10" rx="1"/><path d="M1.5 6h8.5" /><path d="M3.5 8.5h4.5M3.5 10.5h3"/><rect x="14" y="11.5" width="8.5" height="10" rx="1"/><path d="M14 15h8.5M16 17.5h4.5M16 19.5h3"/><path d="M10 7.5h2v9h2"/><path d="M11 6.2v2.6"/><path d="M12 16.5l2-1.8M12 16.5l2 1.8"/>`,
  "User journey": `<path d="M4.5 9.5L12 15l7.5-8" stroke-dasharray="1.6 1.8"/><circle cx="4.5" cy="9.5" r="3.3" class="o"/><path d="M3 10.2q1.5 1.3 3 0"/><circle cx="12" cy="15" r="3.3" class="o"/><path d="M10.5 16.6q1.5-1.3 3 0"/><circle cx="19.5" cy="7" r="3.3" class="o"/><path d="M18 7.6q1.5 1.5 3 0"/>`,
  "Gantt": `<path d="M2.5 2.5v19h19"/><rect x="5" y="4.5" width="7" height="3" rx="1" class="f"/><rect x="9" y="9.5" width="8" height="3" rx="1" class="s"/><rect x="14" y="14.5" width="7" height="3" rx="1" class="f"/><path d="M12 7.5v2M17 12.5v2"/>`,
  "Timeline": `<path d="M1.5 12h21"/><path d="M5 12V6M12 12v6M19 12V6"/><circle cx="5" cy="12" r="1.8" class="f"/><circle cx="12" cy="12" r="1.8" class="f"/><circle cx="19" cy="12" r="1.8" class="f"/><path d="M2.5 4.5h5M9.5 19.5h5M16.5 4.5h5"/>`,
  "Mind map": `<ellipse cx="12" cy="12" rx="4" ry="3" class="s"/><path d="M8.3 10.8C6 9 5.5 6 3.5 5.5M15.7 10.8C18 9 18.5 6 20.5 5.5M8.3 13.2C6 15 5.5 18 3.5 18.5M15.7 13.2C18 15 18.5 18 20.5 18.5M12 9V4"/><circle cx="3.5" cy="5.5" r="1.7" class="f"/><circle cx="20.5" cy="5.5" r="1.7" class="f"/><circle cx="3.5" cy="18.5" r="1.7" class="f"/><circle cx="20.5" cy="18.5" r="1.7" class="f"/><circle cx="12" cy="3" r="1.7" class="f"/>`,
  "Venn": `<path d="M12 6.23A6.5 6.5 0 0 1 12 17.77A6.5 6.5 0 0 1 12 6.23z" class="f"/><circle cx="9" cy="12" r="6.5"/><circle cx="15" cy="12" r="6.5"/>`,
  "Quadrant": `<rect x="2.5" y="2.5" width="19" height="19" rx="1.5"/><path d="M12 2.5v19M2.5 12h19"/><rect x="12" y="2.5" width="9.5" height="9.5" class="s" stroke="none"/><circle cx="16.5" cy="6" r="1.5" class="f"/><circle cx="7" cy="8" r="1.5" class="f"/><circle cx="15" cy="16.5" r="1.5" class="f"/><circle cx="6" cy="17" r="1.5" class="f"/>`,
  "Pie": `<path d="M11 5A8 8 0 1 0 19 13H11z"/><path d="M11 13l-6.2 5"/><path d="M13.5 2.5v8h8a8 8 0 0 0-8-8z" class="s"/>`,
  "Bar and line chart": `<path d="M2.5 2.5v19h19"/><rect x="5" y="13" width="3.2" height="8.5" class="s"/><rect x="10.4" y="9" width="3.2" height="12.5" class="s"/><rect x="15.8" y="11" width="3.2" height="10.5" class="s"/><path d="M6.6 10l5.4-5 5.4 3 3.6-4"/><circle cx="6.6" cy="10" r="1.3" class="f"/><circle cx="12" cy="5" r="1.3" class="f"/><circle cx="17.4" cy="8" r="1.3" class="f"/>`,
  "Sankey": `<path d="M5 3.5C12 3.5 12 2.5 19 2.5v7C12 9.5 12 11 5 11z" class="s" stroke="none"/><path d="M5 11C12 11 12 13 19 13v8.5C12 21.5 12 20.5 5 20.5z" class="s" stroke="none"/><rect x="2" y="3.5" width="3" height="17" rx=".8" class="f"/><rect x="19" y="2.5" width="3" height="7" rx=".8" class="f"/><rect x="19" y="13" width="3" height="8.5" rx=".8" class="f"/>`,
  "Requirements": `<rect x="2" y="2" width="11" height="13" rx="1"/><path d="M4.5 5.5h6M4.5 8.5h6M4.5 11.5h3.5"/><path d="M13 8.5h5V11"/><circle cx="18" cy="16.5" r="5" class="s"/><path d="M15.8 16.6l1.5 1.5 3-3.1"/>`,
  "Git graph": `<path d="M2 17h20"/><path d="M6.5 17c0-6 1.5-9 5-9h1c3.5 0 5 3 5 9"/><circle cx="4" cy="17" r="2" class="o"/><circle cx="11" cy="17" r="2" class="o"/><circle cx="20" cy="17" r="2" class="o"/><circle cx="12" cy="8" r="2" class="f"/><circle cx="17.5" cy="17" r="2.3" class="f"/>`,
  "C4 context": `<circle cx="5" cy="4.5" r="2.5"/><path d="M1.5 11.5a3.5 3.5 0 0 1 7 0z"/><path d="M8.5 6.5h3.5M10.5 4.8l1.6 1.7-1.6 1.7"/><rect x="12.5" y="2" width="9.5" height="8.5" rx="1.5" class="s"/><path d="M17.25 10.5v3.5"/><rect x="12.5" y="14" width="9.5" height="8" rx="1.5" stroke-dasharray="2 1.6"/>`,
  "Block": `<rect x="2" y="3" width="6" height="5" rx="1" class="s"/><rect x="9" y="3" width="6" height="5" rx="1"/><rect x="16" y="3" width="6" height="5" rx="1" class="s"/><rect x="2" y="9.5" width="13" height="5" rx="1"/><rect x="16" y="9.5" width="6" height="11.5" rx="1" class="f"/><rect x="2" y="16" width="6" height="5" rx="1"/><rect x="9" y="16" width="6" height="5" rx="1" class="s"/>`,
  "Packet": `<path d="M2 2.5V4.5M7 2.5V4M12 2.5V4.5M17 2.5V4M22 2.5V4.5"/><rect x="2" y="6" width="20" height="6"/><path d="M12 6v6"/><rect x="2" y="6" width="10" height="6" class="s" stroke="none"/><rect x="2" y="14" width="20" height="6"/><path d="M7 14v6M15 14v6"/><rect x="7" y="14" width="8" height="6" class="s" stroke="none"/>`,
  "Kanban": `<rect x="1.5" y="2" width="6" height="20" rx="1.5"/><rect x="9" y="2" width="6" height="20" rx="1.5"/><rect x="16.5" y="2" width="6" height="20" rx="1.5"/><rect x="3" y="4" width="3" height="3" rx=".6" class="f"/><rect x="3" y="8.5" width="3" height="3" rx=".6" class="f"/><rect x="3" y="13" width="3" height="3" rx=".6" class="f"/><rect x="10.5" y="4" width="3" height="3" rx=".6" class="f"/><rect x="10.5" y="8.5" width="3" height="3" rx=".6" class="f"/><rect x="18" y="4" width="3" height="3" rx=".6" class="f"/>`,
  "Architecture": `<rect x="1.5" y="1.5" width="14" height="12" rx="2" stroke-dasharray="2 1.6"/><rect x="4" y="5" width="4" height="4" rx="1" class="s"/><rect x="9.5" y="5" width="4" height="4" rx="1" class="s"/><path d="M8 7h1.5M13.5 7h4.5v6"/><ellipse cx="18" cy="14.5" rx="3.8" ry="1.5"/><path d="M14.2 14.5v5.5c0 .9 1.7 1.6 3.8 1.6s3.8-.7 3.8-1.6v-5.5"/>`,
  "Radar": `<path d="M12 3l9 6.6-3.4 10.6H6.4L3 9.6z"/><path d="M12 12V3M12 12l9-2.4M12 12l5.6 8.2M12 12l-5.6 8.2M12 12L3 9.6" stroke-width="1"/><path d="M12 6l6 4.2-3 6.8-7 1-2.5-7.6z" class="s"/>`,
  "Treemap": `<rect x="2" y="3" width="11" height="10" class="s" stroke="none"/><rect x="2" y="3" width="20" height="18" rx="1"/><path d="M13 3v18M2 13h11M13 10h9M17.5 10v11M7 13v8"/>`,
  "Fishbone": `<path d="M2 12h14"/><rect x="16" y="8.5" width="6" height="7" rx="1" class="s"/><path d="M4 4.5l3.5 7.5M10 4.5l3.5 7.5M4 19.5l3.5-7.5M10 19.5l3.5-7.5"/><path d="M5.2 7h-2M11.2 7h-2M5.2 17h-2M11.2 17h-2" stroke-width="1"/>`,

  // Drag and drop
  "Blank canvas": `<rect x="2.5" y="2.5" width="19" height="19" rx="2" stroke-dasharray="2.4 2"/><path d="M12 8v8M8 12h8"/>`,
  "Org chart": `<rect x="8" y="2" width="8" height="5" rx="1" class="f"/><path d="M12 7v4M4.5 11h15M4.5 11v3M12 11v3M19.5 11v3"/><rect x="1.5" y="14" width="6" height="4.5" rx="1"/><rect x="9" y="14" width="6" height="4.5" rx="1"/><rect x="16.5" y="14" width="6" height="4.5" rx="1"/>`,
  "Ownership chart": `<circle cx="5.5" cy="4" r="2.3"/><path d="M2 10.5a3.5 3.5 0 0 1 7 0z"/><rect x="14" y="2" width="8" height="8.5" rx="1"/><path d="M16.5 5h3M16.5 7.5h3" stroke-width="1"/><path d="M5.5 10.5V14h6.5M18 10.5V14h-6"/><path d="M12 14v2.5M10.4 15l1.6 1.6 1.6-1.6"/><rect x="6.5" y="16.5" width="11" height="6" rx="1" class="s"/>`,
  "Network diagram": `<path d="M7.5 9h9a2.7 2.7 0 0 0 .3-5.4 4.2 4.2 0 0 0-8-.8A3.1 3.1 0 0 0 7.5 9z" class="s"/><path d="M12 9v3"/><rect x="7.5" y="12" width="9" height="3" rx="1" class="f"/><path d="M12 15v2M4 17h16M4 17v2M12 17v2M20 17v2"/><rect x="1.5" y="19" width="5" height="3.5" rx=".6"/><rect x="9.5" y="19" width="5" height="3.5" rx=".6"/><rect x="17.5" y="19" width="5" height="3.5" rx=".6"/>`,
  "SWOT": `<rect x="2" y="2" width="20" height="20" rx="1.5"/><path d="M12 2v20M2 12h20"/><rect x="2" y="2" width="10" height="10" class="s" stroke="none"/><path d="M7 4.5v5M4.5 7h5M14.5 7h5M4.5 19.5l5-5M6.5 14.5h3v3"/><path d="M17 14.2l2.8 5H14.2z"/>`,
  "Decision matrix": `<rect x="2" y="2.5" width="20" height="19" rx="1.5"/><rect x="2" y="2.5" width="20" height="5" class="s" stroke="none"/><path d="M2 7.5h20M2 12.2h20M2 16.8h20M8.5 2.5v19M15 2.5v19"/><path d="M10.2 10l1.3 1.2 2-2.2M16.7 14.6l1.3 1.2 2-2.2M10.2 19.2l1.3 1.2 2-2.2" stroke-width="1.3"/>`,
  "Flow of money": `<path d="M2 2h7l3 3v8.5H2z"/><path d="M9 2v3h3"/><path d="M4.5 8h5M4.5 10.8h3.5" stroke-width="1"/><path d="M14 4c3 0 4.5 2 4.5 6M16.6 8.3l1.9 2 1.9-2"/><ellipse cx="17" cy="14.5" rx="4.5" ry="1.8" class="s"/><path d="M12.5 14.5V17c0 1 2 1.8 4.5 1.8s4.5-.8 4.5-1.8v-2.5M12.5 17v2.5c0 1 2 1.8 4.5 1.8s4.5-.8 4.5-1.8V17"/>`,

  // Rows in "Your diagrams"
  "text doc": `<path d="M5 2h9l5 5v15H5z"/><path d="M14 2v5h5"/><path d="M10 11l-2.5 2.5L10 16M14 11l2.5 2.5L14 16"/>`,
  "canvas doc": `<rect x="2.5" y="3" width="8" height="6" rx="1" class="s"/><circle cx="17.5" cy="6" r="3.5"/><path d="M6.5 9v5h7.5"/><path d="M14 11.5l5 5-5 5-5-5z" class="s"/>`,
};

// icon returns a <span class="mark"> holding the drawing for name.
export function icon(name) {
  const span = document.createElement("span");
  span.className = "mark";
  span.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${I[name] || I["Blank canvas"]}</svg>`;
  return span;
}

export const iconNames = Object.keys(I);
