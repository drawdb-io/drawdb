import { getFontEmbedCSS } from "html-to-image";

const padding = 20;
// html-to-image already limits each side to 16,384 px. Also bound the total area.
const maxPixels = 32_000_000;
const relationshipLabel = ".relationship-path + text";

export async function renderDiagram(render, options = {}) {
  const diagram = document.getElementById("diagram");

  // Use the clone's stylesheet to outline labels on transparent backgrounds.
  // Inline styles copied by html-to-image take precedence without !important.
  let fontEmbedCSS;
  if (!options.backgroundColor && diagram.querySelector(relationshipLabel)) {
    const background = getComputedStyle(diagram.parentElement).backgroundColor;
    fontEmbedCSS = `${await getFontEmbedCSS(diagram)}
      ${relationshipLabel} {
        paint-order: stroke !important;
        stroke: ${background} !important;
        stroke-width: 3px !important;
      }`;
  }

  const viewBox = diagram.viewBox.baseVal;
  const bounds = diagram.getBBox();
  const width = Math.ceil(bounds.width) + 2 * padding;
  const height = Math.ceil(bounds.height) + 2 * padding;

  // Match the clone's viewport to its viewBox for 1:1 diagram units, then
  // move the content into the image without panning or zooming the editor.
  const dataUrl = await render(diagram, {
    ...options,
    fontEmbedCSS,
    filter: (node) => !node.classList?.contains("hidden"),
    width,
    height,
    pixelRatio: Math.min(
      options.pixelRatio ?? window.devicePixelRatio,
      Math.sqrt(maxPixels / (width * height)),
    ),
    style: {
      position: "static",
      width: `${viewBox.width}px`,
      height: `${viewBox.height}px`,
      overflow: "visible",
      transform: `translate(${viewBox.x - bounds.x + padding}px, ${viewBox.y - bounds.y + padding}px)`,
    },
  });
  if (dataUrl === "data:,") throw new Error("Could not render diagram");
  return { dataUrl, width, height };
}
