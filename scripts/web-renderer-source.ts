import { readFile } from 'node:fs/promises';
import type { Plugin } from 'esbuild';

export const webRendererEntry = /@remotion[\\/]web-renderer[\\/]dist[\\/]esm[\\/]index\.mjs$/;

// Guard the qualified 4.0.538 compositor seams; requalify after dependency changes.
export function completeWebRendererLayers(source: string) {
  const replace = (before: string, after: string) => {
    if (source.split(before).length !== 2) throw new Error('Remotion layer seam changed; requalify layer composition: ' + before.slice(0,120));
    source = source.replace(before, after);
  };
  // Output owns failure cleanup: graceful source.close() rejects on a reclaimed codec.
  // Await forced cancellation before another render starts, including recovery attempts.
  if (!source.includes('await output.cancel().catch(() => {});') || !source.includes('contextToDraw.fontStretch = getCanvasFontStretch(fontStretch);')) throw new Error('Remotion upstream cleanup/font fixes changed; requalify export.');
  replace(`    [Symbol.dispose]: () => {
      videoSampleSource.close();
    }`, `    [Symbol.dispose]: () => {} // Output.cancel() force-closes failed sources.`);
  replace('    contextToDraw.textRendering = textRendering;', `    contextToDraw.textRendering = ({ optimizespeed: "optimizeSpeed", optimizelegibility: "optimizeLegibility", geometricprecision: "geometricPrecision" })[textRendering.toLowerCase()] ?? "auto";`);
  // Keep compositor style invalidations and host-page CSS out of the editor tree.
  replace('  const cleanupCSS = Internals3.CSSUtils.injectCSS(Internals3.CSSUtils.makeDefaultPreviewCSS(`.${scaffoldClassName}`, "white"));\n  wrapper.appendChild(div);', `  const shadow = wrapper.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = Internals3.CSSUtils.makeDefaultPreviewCSS("." + scaffoldClassName, "white");
  shadow.append(style, div);
  const cleanupCSS = () => style.remove();`);
  replace('      const drawable = await turnSvgIntoDrawable(node);', `      if (node.hasAttribute("data-eddy-vector")) {
        // Paint native document vectors once in device space; image rasterization loses affine/fractional edge coverage.
        const ctx = contextToDraw, box = node.viewBox.baseVal;
        ctx.save();
        try {
          ctx.translate(dimensions.left, dimensions.top);
          ctx.scale(dimensions.width / box.width, dimensions.height / box.height);
          ctx.translate(-box.x, -box.y);
          for (const child of node.children) {
            const style = getComputedStyle(child), number = name => Number(child.getAttribute(name) || 0);
            let path;
            if (child.tagName === "path") path = new Path2D(child.getAttribute("d") || "");
            else if (child.tagName === "polygon") path = new Path2D("M " + child.getAttribute("points") + " Z");
            else if (child.tagName === "ellipse") { path = new Path2D(); path.ellipse(number("cx"),number("cy"),number("rx"),number("ry"),0,0,Math.PI*2); }
            else throw new Error("Unsupported native Eddy vector node: " + child.tagName);
            if (style.fill !== "none") { ctx.fillStyle = style.fill; ctx.fill(path, child.getAttribute("fill-rule") || "nonzero"); }
            if (style.stroke !== "none" && parseFloat(style.strokeWidth) > 0) {
              ctx.strokeStyle = style.stroke; ctx.lineWidth = parseFloat(style.strokeWidth);
              ctx.lineJoin = style.strokeLinejoin; ctx.lineCap = style.strokeLinecap; ctx.miterLimit = 4;
              ctx.stroke(path);
            }
          }
        } finally { ctx.restore(); }
        return;
      }
      const drawable = await turnSvgIntoDrawable(node);`);
  // A root marker scopes these limits to structured-effect scenes; legacy allocation stays unchanged.
  source = `const effectSurfaceBudget = new WeakMap();
  const checkEffectSurface = (width, height, element, state, reset = false) => {
    if (!element.closest?.('[data-structured-effects]') && !element.querySelector?.('[data-structured-effects]')) return;
    if (![width,height].every(Number.isFinite) || width < 0 || height < 0 || width > 4096 || height > 4096 || width * height > 16777216)
      throw new Error('Effects surface exceeds 4096px / 16777216 pixels. Reduce bounds, scale or blur.');
    const bytes = (reset ? 0 : effectSurfaceBudget.get(state) || 0) + width * height * 4;
    if (bytes > 268435456) throw new Error('Effects frame allocation exceeds 256 MiB. Reduce nested effects or bounds.');
    effectSurfaceBudget.set(state, bytes);
    state.__eddyPerspectiveAllocation?.(width * height * 4);
  };\n` + source;
  replace('  const canvas = new OffscreenCanvas(scaledWidth, scaledHeight);',
    `  checkEffectSurface(scaledWidth, scaledHeight, element, internalState, !!element.querySelector?.('[data-structured-effects]'));
  const canvas = new OffscreenCanvas(scaledWidth, scaledHeight);`);
  // Chromium serializes very small percentage stops in scientific notation.
  replace('const posMatch = remaining.match(/(-?\\d+\\.?\\d*)(%|px)?/);',
    'const posMatch = remaining.match(/([+-]?(?:\\d*\\.\\d+|\\d+\\.?\\d*)(?:e[+-]?\\d+)?)(%|px)?/i);');
  replace('maskImageInfo = maskImageValue ? parseMaskImage(maskImageValue) : null;',
    `maskImageInfo = parent.hasAttribute('data-eddy-radial-mask') && maskImageValue?.startsWith('url("data:image/png;base64,')
      ? { eddyRadial: maskImageValue.slice(5, -2) } : maskImageValue ? parseMaskImage(maskImageValue) : null;`);
  replace('  if (maskImageInfo.type === "linear-gradient") {', `  if (maskImageInfo.eddyRadial) {
    const image = new Image(); image.src = maskImageInfo.eddyRadial;
    await image.decode();
    checkEffectSurface(image.width, image.height, tempContext.canvas.__eddyElement, tempContext.canvas.__eddyState);
    tempContext.save();
    try {
      tempContext.globalCompositeOperation = 'destination-in';
      tempContext.globalAlpha = 1; tempContext.filter = 'none';
      tempContext.drawImage(image, rectToFill.left, rectToFill.top, rectToFill.width, rectToFill.height);
    } finally { tempContext.restore(); }
    return;
  }
  if (maskImageInfo.type === "linear-gradient") {`);
  replace('  const canvas = new OffscreenCanvas(scaledWidth, scaledHeight);', `  const canvas = new OffscreenCanvas(scaledWidth, scaledHeight);
  canvas.__eddyElement = element; canvas.__eddyState = internalState;`);
  // Capture and neutralize only the current layer's blend while completing its content.
  replace('  let opacity = 1;', '  let opacity = 1;\n  let blendMode = "normal", blendGroup = false;');
  replace('      opacity = parseFloat(computedStyle.opacity);', `      opacity = parseFloat(computedStyle.opacity);
      blendMode = computedStyle.mixBlendMode || "normal";
      blendGroup = parent.hasAttribute("data-eddy-blend-group") && computedStyle.isolation === "isolate";
      const originalBlend = parent.style.mixBlendMode, originalIsolation = parent.style.isolation;
      parent.style.mixBlendMode = "normal";
      if (blendGroup) parent.style.isolation = "auto";
      const blendParent = parent;
      toReset.push(() => { blendParent.style.mixBlendMode = originalBlend; blendParent.style.isolation = originalIsolation; });`);
  replace('    nativeTransformOrigin,\n    computedStyle: elementComputedStyle,', '    nativeTransformOrigin,\n    blendMode, blendGroup,\n    computedStyle: elementComputedStyle,');
  replace('const { opacity, computedStyle, totalMatrix, dimensions, precompositing } = transforms;', 'const { opacity, blendMode, blendGroup, computedStyle, totalMatrix, dimensions, precompositing } = transforms;');
  const clipStart = source.indexOf('function setClipPath({');
  const clipEnd = source.indexOf('// src/drawing/get-background-fill.ts', clipStart);
  if (clipStart < 0 || clipEnd < 0) throw new Error('Remotion clip seam changed; requalify clip composition.');
  const clipSource = source.slice(clipStart, clipEnd);
  if (clipSource.split('  rect\n})').length !== 2 || clipSource.split('ctx.clip(').length !== 6)
    throw new Error('Remotion clip seam changed; requalify clip composition.');
  replace(clipSource, clipSource.replace('  rect\n})', '  rect,\n  coverage = false\n})')
    .replaceAll('ctx.clip(', 'ctx[coverage ? "fill" : "clip"]('));
  replace('var compose = async ({\n  element,', 'var compose = async ({\n  element,\n  transformRoot = element,');
  replace('        rootElement: element,', '        rootElement: transformRoot,');
  replace('  cutout,\n  htmlInCanvasContext,', '  cutout,\n  transformRoot = element,\n  htmlInCanvasContext,');
  replace('  await compose({\n    element,', '  await compose({\n    element,\n    transformRoot,');
  // Padding changes texture-edge coverage; a local CSS mask clips filtered paint to its box.
  replace('precomposeRect = roundToExpandRect(getPrecomposeRectForMask(element));',
    'precomposeRect = roundToExpandRect(localMask ? dimensions : getPrecomposeRectForMask(element));');
  replace('      if (!doRectsIntersect(precomposeRect, parentRect)) {',
    '      if (!doRectsIntersect(localMask ? transformDOMRect({ rect: precomposeRect, matrix: totalMatrix }) : precomposeRect, parentRect)) {');
  replace('      if (precompositing.needsFilterPrecompositing) {\n        const tentativePrecomposeRect',
    '      if (precompositing.needsFilterPrecompositing && !localMask) {\n        const tentativePrecomposeRect');
  replace('      const tempContext = await createLayer({', `      // Complete local filters before masking; disposal restores the original style.
      if (localMask && precompositing.needsFilterPrecompositing) {
        element.style.filter = precompositing.needsFilterPrecompositing;
      }
      const tempContext = await createLayer({`);
  replace('      if (precompositing.needsFilterPrecompositing) {\n        applyFilterToDrawOperation',
    '      if (precompositing.needsFilterPrecompositing && !localMask) {\n        applyFilterToDrawOperation');
  const maskedMerge = `      const drawPrecomposedCanvas = () => {
        context.drawImage(drawable, 0, 0, drawable.width, drawable.height, destinationRect.left - parentRect.x * parentOffsetScale, destinationRect.top - parentRect.y * parentOffsetScale, destinationRect.width, destinationRect.height);
      };`;
  replace(maskedMerge, `      const drawPrecomposedCanvas = () => {
        context.save();
        try {
        context.globalCompositeOperation = blendMode === "normal" ? "source-over" : blendMode;
        context.drawImage(drawable, 0, 0, drawable.width, drawable.height, destinationRect.left - parentRect.x * parentOffsetScale, destinationRect.top - parentRect.y * parentOffsetScale, destinationRect.width, destinationRect.height);
        } finally { context.restore(); }
      };`);
  const seam = '    if (precompositing.needsPrecompositing) {';
  if (source.split(seam).length !== 2) throw new Error('Remotion layer seam changed; requalify layer composition.');
  return source.replace(seam, `
    const layerFilter = precompositing.needsFilterPrecompositing || computedStyle.filter;
    const localMask = precompositing.needsMaskImage && totalMatrix.is2D;
    const clipPath = computedStyle.clipPath;
    const needsClip = clipPath && clipPath !== "none";
    // One solid background paint already has correct per-draw opacity.
    const singlePaint = element.tagName === "DIV" && !element.hasChildNodes() && computedStyle.backgroundImage === "none" &&
      computedStyle.boxShadow === "none" && computedStyle.outlineStyle === "none" &&
      ["borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth"].every(name => parseFloat(computedStyle[name]) === 0);
    // shortcut: 3D roots retain upstream composition, upgrade with 3D qualification.
    if (!precompositing.needsMaskImage && totalMatrix.is2D &&
        (needsClip || (opacity !== 1 && !singlePaint || blendMode !== "normal" || blendGroup) && (!layerFilter || layerFilter === "none"))) {
      // Device-space isolation avoids rasterizing the affine content a second time.
      transforms[Symbol.dispose]();
      const original = ["opacity", "clip-path", "mix-blend-mode", "isolation"].map(name =>
        [name, element.style.getPropertyValue(name), element.style.getPropertyPriority(name)]);
      element.style.setProperty("opacity", "1");
      element.style.setProperty("mix-blend-mode", "normal");
      element.style.setProperty("isolation", "auto");
      if (needsClip) element.style.setProperty("clip-path", "none");
      try {
        // Keep the parent's device-pixel grid so smaller tiles retain affine edge coverage.
        let cutout = parentRect, offsetX = 0, offsetY = 0;
        // Filter outsets can extend beyond DOM bounds; retain the full viewport for those layers.
        const filtered = [element, ...element.querySelectorAll("*")].some(node => getComputedStyle(node).filter !== "none");
        if (!filtered) {
          const bounds = getBiggestBoundingClientRect(element);
          offsetX = Math.max(0, Math.floor((bounds.left - parentRect.x) * scale) - 1);
          offsetY = Math.max(0, Math.floor((bounds.top - parentRect.y) * scale) - 1);
          const right = Math.min(Math.ceil(parentRect.width * scale), Math.ceil((bounds.right - parentRect.x) * scale) + 1);
          const bottom = Math.min(Math.ceil(parentRect.height * scale), Math.ceil((bounds.bottom - parentRect.y) * scale) + 1);
          if (right <= offsetX || bottom <= offsetY) return { type: "skip-children" };
          cutout = new DOMRect(parentRect.x + offsetX / scale, parentRect.y + offsetY / scale,
            (right - offsetX) / scale, (bottom - offsetY) / scale);
        }
        const content = await createLayer({ cutout, element, transformRoot: rootElement,
          logLevel, internalState, scale, onlyBackgroundClipText: false, waitForPageResponsiveness });
        if (needsClip) {
          // Fill the same local path: Canvas clip has binary coverage on the qualified backend.
          content.save();
          try {
            setTransform({ ctx: content, transform: totalMatrix, parentRect: cutout, scale });
            content.globalCompositeOperation = "destination-in";
            content.globalAlpha = 1;
            content.filter = "none";
            content.fillStyle = "white";
            const clipRect = new DOMRect(dimensions.left - cutout.x, dimensions.top - cutout.y, dimensions.width, dimensions.height);
            setClipPath({ ctx: content, clipPath, rect: clipRect, coverage: true })();
          } finally {
            content.restore();
          }
        }
        context.save();
        try {
          context.setTransform(new DOMMatrix);
          context.globalAlpha *= opacity;
          context.globalCompositeOperation = blendMode === "normal" ? "source-over" : blendMode;
          context.filter = "none";
          context.drawImage(content.canvas, offsetX, offsetY);
        } finally {
          context.restore();
        }
        internalState.addPrecompose({ canvasWidth: cutout.width, canvasHeight: cutout.height });
        return { type: "skip-children" };
      } finally {
        for (const [name, value, priority] of original) {
          if (value) element.style.setProperty(name, value, priority);
          else element.style.removeProperty(name);
        }
      }
    }
    if (!precompositing.needsMaskImage && totalMatrix.is2D && layerFilter && layerFilter !== "none") {
      const clipPath = computedStyle.clipPath;
      const original = ["opacity", "filter", "clip-path"].map(name =>
        [name, element.style.getPropertyValue(name), element.style.getPropertyPriority(name)]);
      element.style.setProperty("opacity", "1");
      element.style.setProperty("filter", "none");
      element.style.setProperty("clip-path", "none");
      try {
        const bounds = getBiggestBoundingClientRect(element);
        let padding = 0;
        const visit = (node, inherited, ancestorScale) => {
          const style = getComputedStyle(node);
          const matrix = new DOMMatrix(node === element || style.transform === "none" ? undefined : style.transform);
          const localScale = ancestorScale * Math.max(Math.abs(matrix.a) + Math.abs(matrix.c), Math.abs(matrix.b) + Math.abs(matrix.d));
          const filter = node === element ? layerFilter : style.filter;
          let spread = 0;
          for (const match of filter.matchAll(/blur\\(([\\d.]+)px\\)|drop-shadow\\(((?:[^()]+|\\([^()]*\\))+)\\)/g)) {
            if (match[1]) spread += Number(match[1]) * 3;
            else {
              const shadow = parseDropShadowExpansion(match[0]);
              spread += Math.max(shadow.left, shadow.right, shadow.top, shadow.bottom);
            }
          }
          padding = Math.max(padding, inherited + spread * localScale);
          for (const child of node.children) visit(child, inherited + spread * localScale, localScale);
        };
        visit(element, 0, 1);
        const cutout = roundToExpandRect(new DOMRect(bounds.x - padding, bounds.y - padding,
          bounds.width + padding * 2, bounds.height + padding * 2));
        const content = await createLayer({ cutout, element, logLevel, internalState, scale,
          onlyBackgroundClipText: false, waitForPageResponsiveness });
        let drawable = content.canvas;
        checkEffectSurface(drawable.width, drawable.height, element, internalState);
        const filtered = new OffscreenCanvas(drawable.width, drawable.height);
        const filteredContext = filtered.getContext("2d");
        if (!filteredContext) throw new Error("Could not get layer filter context");
        filteredContext.filter = layerFilter.replace(/([+-]?[\\d.]+)px/g, (_, n) => Number(n) * scale + "px");
        filteredContext.drawImage(drawable, 0, 0);
        drawable = filtered;
        context.save();
        try {
          setTransform({ ctx: context, transform: totalMatrix, parentRect, scale });
          const finishClip = setClipPath({ ctx: context, clipPath, rect });
          try {
            context.globalAlpha *= opacity;
            context.globalCompositeOperation = blendMode === "normal" ? "source-over" : blendMode;
            context.filter = "none";
            context.drawImage(drawable, 0, 0, drawable.width, drawable.height,
              cutout.x - parentRect.x, cutout.y - parentRect.y, cutout.width, cutout.height);
          } finally {
            finishClip();
          }
        } finally {
          context.restore();
        }
        internalState.addPrecompose({ canvasWidth: cutout.width, canvasHeight: cutout.height });
        return { type: "skip-children" };
      } finally {
        for (const [name, value, priority] of original) {
          if (value) element.style.setProperty(name, value, priority);
          else element.style.removeProperty(name);
        }
      }
    }
${seam}`) + `
// The same completed local compositor feeds perspective preview, still and encoder canvases.
export async function eddyCapturePerspectiveLocalLayer(element, onBounds, onAllocation, viewport) {
  const state = makeInternalState();
  state.__eddyPerspectiveAllocation = onAllocation;
  try {
    const origin = element.getBoundingClientRect();
    const bounds = getBiggestBoundingClientRect(element);
    let padding = 0;
    const visit = (node, inherited, ancestorScale) => {
      const style = getComputedStyle(node), matrix = new DOMMatrix(style.transform === 'none' ? undefined : style.transform);
      const localScale = ancestorScale * Math.max(Math.abs(matrix.a)+Math.abs(matrix.c),Math.abs(matrix.b)+Math.abs(matrix.d));
      let spread = 0;
      for (const match of style.filter.matchAll(/blur\\(([\\d.]+)px\\)|drop-shadow\\(((?:[^()]+|\\([^()]*\\))+)\\)/g)) {
        if (match[1]) spread += Number(match[1])*3;
        else { const shadow = parseDropShadowExpansion(match[0]); spread += Math.max(shadow.left,shadow.right,shadow.top,shadow.bottom); }
      }
      padding = Math.max(padding,inherited+spread*localScale);
      for (const child of node.children) visit(child,inherited+spread*localScale,localScale);
    };
    visit(element,0,1);
    const cutout = viewport ? new DOMRect(origin.x+viewport.x,origin.y+viewport.y,viewport.width,viewport.height) : roundToExpandRect(new DOMRect(bounds.x-padding,bounds.y-padding,bounds.width+padding*2,bounds.height+padding*2));
    const local = {x:cutout.x-origin.x,y:cutout.y-origin.y,width:cutout.width,height:cutout.height};
    onBounds(local);
    const content = await createLayer({element,cutout,scale:1,logLevel:'error',internalState:state,onlyBackgroundClipText:false,waitForPageResponsiveness:null});
    return {canvas:content.canvas,bounds:local};
  } finally { state[Symbol.dispose](); }
}
`;
}

export const webRendererPlugin: Plugin = {
  name: 'completed-web-renderer-layers',
  setup(build) {
    build.onLoad({ filter: webRendererEntry }, async ({ path }) => ({
      contents: completeWebRendererLayers(await readFile(path, 'utf8')), loader: 'js',
    }));
  },
};
