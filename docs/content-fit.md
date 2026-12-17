# Why draw children inside the card?

A row grew from 160 to 400 px in the resize lab. Its dot stayed 40 px wide in both layouts. Scaling the destination snapshot back to 160 px squeezed the dot to 16 px and compressed the text.

## What the lab ruled out

- **Crop a parent texture (atlas).** A front badge hid pixels from the badge behind it. Moving the crops apart exposed missing pixels and fragments of the other badge. Hit zones still followed the parent transform.
- **Detach each child.** Separate textures solved overlap, but moving buttons out of the card broke descendant selectors and click delegation.
- **Counter-scale with live CSS.** Changing transforms inside the card each frame caused jitter and repeated uploads of the card.
- **Rasterize each child.** Static pixels could move independently. A picture of an input had no live caret or native hit target.

## What to check on a real card

Nested `drawable` elements keep the event path inside the card. Test overlapping buttons at a rounded, clipped edge. Drawing and hit testing need the same sibling order and clip. Check that the front button gets the click and the clipped area doesn't.

A row's width includes empty space. The lab measured the single line of text separately to avoid stretching its letters. A growing input needs real layout for its text, caret and border. Resizing and uploading just that field let unchanged siblings reuse their textures. Each extra layer costs a draw and texture space.

Try `border-radius: 999px` on a 120×240 pill that becomes 240×120. Both endpoints clamp to 60 px. At 180×180, the correct radius is 90 px. Clamping at draw time preserves that circle.

The root still moves to the shared canvas. Don't rely on a former ancestor for event delegation, styling or implicit form ownership while parked. Text rewrap and complex paint can require a whole-card snapshot.

## Reproduce the comparisons

Run `python3 -m http.server 8080` at the repo root. Open [the resize cases](http://localhost:8080/tests/resize.html) in Chrome with WebGL2 and HTML-in-Canvas enabled. Run all, then repeat with [stretch](http://localhost:8080/tests/resize.html?stretch). The [instance defaults](http://localhost:8080/tests/resize.html?defaults) run the same cases with `createGlFlip()` and no constructor options. Both preservation runs check reversal, selection, cleanup, fallback and texture eviction.

The recordings compare the same markup and spring against `a47546d` and the new renderer in Chrome 159. Both panes use plain vertex and fragment effects and zero motion blur. Each pair advances on the same clock. The recordings slow down the resize for inspection, so don't use them to measure frame rate.

| Case | What to watch |
| --- | --- |
| [Bento steps](content-fit/steps.webp) | The dot stays round and the border keeps its thickness. |
| [Pick & Pack](content-fit/pack.webp) | The art grows from 60 to 92 px while the label keeps its proportions. |
| [Notification](content-fit/notify.webp) | The message moves sideways ahead of the vertical collapse. |
| [Live input](content-fit/input.webp) | The input changes position while its text and border stay legible. |
| [Overlap](content-fit/overlap.webp) | The two badges retain separate pixels where they overlap. |
| [Nested row](content-fit/row.webp) | The label shares a row with a dot and a button. No text wrapper is required. |
| [Stack and clip](content-fit/clip.webp) | The front control appears first in the DOM but wins the overlapping hit test. |
| [Pill](content-fit/pill.webp) | The midpoint is a circle with a continuous border. |
| [Fluid input](content-fit/search.webp) | The field grows from 138 to 326 px without stretching its text. |

## Cost and limits

Start with one layer per direct child. Only descend through a transparent wrapper that would distort its contents. Inspect no more than 96 descendant elements and keep at most 32 layers. If a later upload evicts a layer, return the whole card to the DOM rather than draw a partial frame. A selector matches direct children. Unmatched children follow the card scale. Axis lead and stagger control placement, not collision avoidance.

Keep unchanged layers on the GPU. For a field that changes width, reserve enough texture space for either endpoint. Each new paint updates the used rectangle. A rounded clip can also require fresh pixels: `canvasClip` accepts a rectangle, so a control crossing a curved corner uses a CSS clip too.

Test that curve in both directions. Chrome also applies the parked root's overflow clip to native hits. Scaling that destination curve can reject a click several pixels inside the visible button on the way back. For clipped controls, let the shader clip the pixels and the individual control clip the hits. Restore the root's overflow when it goes home.

Keep a flat snapshot for explicit effects, content replacement, unsupported paint or missing layout boxes. A nested animation can preserve only the event path inside the parked root. The lab could keep an enclosing form by moving an exclusive canvas inside it. Moving the shared glass canvas would move every other flight too, so the library doesn't do that.
