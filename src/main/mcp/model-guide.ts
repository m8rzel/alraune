import { MODEL_MAX_PARTS, MODEL_SOURCE_MAX } from '@shared/model3d'

// Cheat sheet for model_create, returned by model_guide. Every call in the examples is checked by tests/cad-run.test.ts.
export const MODEL_EXAMPLES: Record<string, string> = {
  bracket: `// Angle bracket with two screw holes and an inner fillet
const width = param('Width', 60, { min: 55, max: 120 }), height = param('Height', 45, { min: 25, max: 100 })
const hole = param('Hole', 6, { min: 3, max: 10, step: 0.5 })
const depth = 30, wall = 5
const base = box(width, depth, wall)
const back = box(wall, depth, height)
const holes = [25, 45].map((x) => cylinder(hole / 2, wall + 2, { at: [x, depth / 2, -1] }))
return shape(base)
  .fuse(back)
  .fillet(edgeFinder().inDirection('Y').atDistance(0, [wall, depth / 2, wall]), 4)
  .cutAll(holes)
  .val`,
  enclosure: `// Box with a separate lid: two parts, each with a name and a color
const [w, d, h] = [80, 50, 30], wall = 2, gap = 0.2
const outer = drawRoundedRectangle(w, d, 6).sketchOnPlane('XY').extrude(h)
const inner = drawRoundedRectangle(w - 2 * wall, d - 2 * wall, 4).sketchOnPlane('XY', wall).extrude(h)
const body = shape(outer).cut(inner).val
const plate = drawRoundedRectangle(w, d, 6).sketchOnPlane('XY', h).extrude(wall)
const rim = drawRoundedRectangle(w - 2 * wall - 2 * gap, d - 2 * wall - 2 * gap, 4 - gap).sketchOnPlane('XY', h - 3).extrude(3)
const lid = shape(plate).fuse(rim).val
return [
  { shape: body, name: 'Housing', color: '#8fa3b8' },
  { shape: lid, name: 'Lid', color: '#d9a066' }
]`,
  knob: `// Turned part from a half profile, with a hexagonal pocket
const profile = draw([0, 0]).lineTo([15, 0]).lineTo([15, 12]).lineTo([9, 20]).lineTo([0, 20]).close()
const body = profile.sketchOnPlane('XZ').revolve()
const pocket = drawPolysides(5, 6).sketchOnPlane('XY', -1).extrude(9)
return shape(body).cut(pocket).val`,
  flange: `// Flange with a bolt circle; holes placed in a loop
const bolts = Array.from({ length: 6 }, (_, i) => {
  const a = (i * Math.PI) / 3
  return cylinder(3.3, 20, { at: [32 * Math.cos(a), 32 * Math.sin(a), -5] })
})
return shape(cylinder(42, 8))
  .fuse(cylinder(20, 25))
  .cut(cylinder(14, 40, { at: [0, 0, -5] }))
  .cutAll(bolts)
  .chamfer(edgeFinder().ofCurveType('CIRCLE').atDistance(20, [0, 0, 25]), 1)
  .val`
}

export const MODEL_BOUNDARY =
  'Not for weapons: never model firearms, their parts or accessories, ammunition, explosive devices or their casings, weapon mounts, or replicas, props and scale models of weapons, whatever the stated purpose. If the shape is or becomes one, say so and stop.'

export const modelGuide = (): string => `# Building 3D models

The code is plain JavaScript (async, no import/export) that ends with \`return\`. All functions of brepjs are already in scope. Units are millimeters, Z points up, "front" is seen along +Y. Angles in rotate() are degrees.
Return one shape or a list \`[{ shape, name, color: '#rrggbb' }, …]\` for several parts. Add \`bought: true\` to every part that comes finished (motor, board, display, screw, bearing): it is shown and has its dimensions, but is left out of the files for printing. Screws of the same kind that hold the same two parts are one bought part (fuse them), not one part each. \`print: [180, 0, 0]\` (degrees around x, y, z) lays a part flat for printing if it stands differently in the model. Put the dimensions as named constants at the top, so later changes only touch numbers. Sizes the user may want to change get a slider: \`const width = param('Width', 60, { min: 40, max: 120, step: 1 })\` returns the number; label in the language of the user, text and number written directly in the call. Give two to six such sizes, with limits within which the part still works, and derive everything else from them (positions of holes, ribs), so that no value breaks the shape; a title must not contain a size that a slider changes; the build tries both ends of every slider and warns. \`unit: '°'\` or \`unit: ''\` for angles and counts. console.log() output comes back in the answer.

## Solids
- \`box(x, y, z)\` starts at the origin and grows into +X +Y +Z. Careful: with \`{ at: [x, y, z] }\` that point is the CENTER of the box; \`{ centered: true }\` centers it on the origin. To place a corner, use \`shape(box(x, y, z)).translate([x0, y0, z0]).val\`.
- \`cylinder(radius, height, { at, axis: [0, 1, 0], centered: true })\`: at is the center of its base, it grows along axis (default +Z); \`cone(bottomRadius, topRadius, height, { at })\`, \`sphere(radius, { at })\`, \`torus(majorRadius, minorRadius, { at })\`.
- Outlines: \`drawRectangle(w, h)\`, \`drawRoundedRectangle(w, h, r)\`, \`drawCircle(r)\`, \`drawPolysides(r, n)\` are centered on the origin; free: \`draw([x, y]).lineTo([x, y]).threePointsArcTo(end, through).close()\`. Combine with \`.cut()\`, \`.fuse()\`, \`.translate(x, y)\`.
- Outline to solid: \`drawing.sketchOnPlane('XY', offset).extrude(height)\`; \`.sketchOnPlane('XZ').revolve()\` turns around Z (profile: x = radius, y = height). On 'XZ' extrude runs towards -Y, on 'YZ' towards +X.
- Spur gear: \`unwrap(makeExternalGear({ moduleSize: 2, teeth: 20, thickness: 8, bore: 8 })).solid\` around Z; pitch diameter = moduleSize × teeth.
- \`a.sketchOnPlane('XY').loftWith(b.sketchOnPlane('XY', 20))\` blends two outlines.

## Changing shapes
Wrap in \`shape(x)\`, chain, finish with \`.val\`: \`.fuse(b)\`, \`.cut(b)\`, \`.intersect(b)\`, \`.cutAll([b, c])\`, \`.translate([x, y, z])\`, \`.rotate(45, { axis: [0, 0, 1], at: [0, 0, 0] })\`, \`.mirror({ normal: [1, 0, 0], at })\`, \`.scale(2)\`, \`.fillet(edges, r)\`, \`.chamfer(edges, d)\`, \`.shell(faces, wall)\` (faces = the openings, the wall goes inwards), \`.linearPattern([1, 0, 0], count, spacing)\`, \`.circularPattern([0, 0, 1], count)\`, \`.volume()\`, \`.bounds()\`.
- Edges: \`edgeFinder().inDirection('Z')\`, \`.ofCurveType('CIRCLE')\`, \`.atDistance(0, [x, y, z])\` (passes through this point; other numbers: exactly that far away); faces: \`faceFinder().parallelTo('Z')\` (normal along Z), \`.atDistance(0, [x, y, z])\`. Conditions add up; \`.not((f) => …)\` and \`.either([(f) => …, (f) => …])\` combine them. Without a finder, \`.fillet(r)\` rounds all edges.

## Rules of thumb
- Let bodies overlap a little when fusing, and let cutting bodies stick out on both sides (1 mm), never end flush.
- Fillets last and smaller than the adjoining wall. If one fails, try fewer edges or a smaller radius.
- Parts that are to be fitted together need clearance: about 0.2 mm for printing. Walls for printing at least 1.2 mm.
- Model screws as holes: M3 3.4, M4 4.5, M5 5.5, M6 6.6 mm. No modeled threads, they make the model heavy.
- Use model_check first and look at the picture and the numbers: size, volume, one body per part, no overlaps. Only then model_create or model_update.
- If the part holds, carries, clips onto or moves something, show it in use afterwards with model_scenes; its description explains the scenes. Compute with model_loads how much it can take, and strengthen the weak point if a case does not pass. If you lower a load or a goal instead so that it passes, say so in your reply with both values. If it is put together from several parts or with screws or glue, add building instructions with model_steps; model it as separate parts for that, in their final position.
- Large things (a device with electronics, a robot, furniture): save a first rough version with model_create within the first minutes, before any longer research (outer shape, main parts, bought components as plain blocks with the dimensions you know), so the user can already see and correct it. Then look up the exact dimensions and refine one assembly after the other with model_update and edits instead of sending the whole source again. Do not design in files or with a CAD library of your own and transfer the result at the end: the limits (${MODEL_MAX_PARTS} parts, ${MODEL_SOURCE_MAX / 1000} KB of source, 90 seconds to build) would only show then. The overlap warning finds collisions at rest, move actions in model_scenes find them on the way. For firmware, tables and other files work in the folder as usual.
- State assumed dimensions in your reply. Load tests are estimates, not proof of strength or safety; for load-bearing parts say so.

${MODEL_BOUNDARY}

## Examples
${Object.values(MODEL_EXAMPLES).map((e) => `\`\`\`js\n${e}\n\`\`\``).join('\n\n')}
`

export const SCENE_GUIDE = `Coordinates in mm: x to the right, y away from the viewer, z up. The viewer looks from negative y.
- Rooms: workshop, desk and kitchen have a table: top at z = 0, from the wall y = 0 to y = -640 (desk -720), floor far below. hallway and studio have no table: floor at z = 0; hallway has the wall y = 0, studio has no wall. Keep x between -250 and 450 for things on the wall (left of it hangs a tool board, pictures or a shelf). Things on a wall in the workshop: about z 300 to 700, in the hallway about z 1500.
- model.at is where the origin of the model lies: a wall hook modeled with its back at y = 0 stands at y = 0.
- Hanging things (backpack, bag, headphones, keys, weight, hammer, screwdriver) have their origin at the inside top of the loop or the underside of the head: give the point they rest on. Their loop is open along y, so a hook arm pointing to the viewer goes through it; turn [0, 0, 90] for an arm along x. Standing things (mug, bottle, book, phone, plant, ball, box, board) have it in the middle of their underside. rod: middle of its axis, along x. custom: your own simple shapes.
- Start 0.5 mm apart, never inside each other. Things are rigid: a clip does not bend, so let it be put on with a place action (the hand takes it from "from" over "via" to its place). Not modeled: bending, breaking, glue, screws. So a scene shows whether something hangs, fits, tips or falls, not whether it is strong enough; say so for load-bearing parts.
- Moving parts (lid on a hinge, drawer, slider, screw, crank with gears) are separate parts of the model and get a move action; the report says if one runs into another on its way. Put something in or on them, so the scene shows what they are for. The user can pull them along that way with the pointer. Do not list them in loose. Whole turns (360, 720) let a crank go on turning. A knob, a bar or a tab gives the hand something to hold.
- The arm should not hide the thing: it chooses its side itself; hand_from (place) and hand_at change that.
- The user can also pull every free thing with the pointer.`
