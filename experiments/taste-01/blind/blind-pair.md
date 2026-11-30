# taste-01b blind pairwise

- model: glm-4.6v (single family)

## N1 (negative-control)

A = house · B = house

| rep | order | pick | chosen | evidence |
|---|---|---|---|---|
| 1 | a→a | tie | tie | Both frames have identical layout, text, colors, and icons, so their visual identities are indistinguishable. |
| 2 | a→a | tie | tie | Both frames have identical layouts, text, buttons, and icons, so neither has a stronger visual identity. |
| 3 | a→a | tie | tie | Both pages are identical in layout, text, and visual elements, so neither has a stronger visual identity. |

counts: {"tie":3}

## N2 (negative-control)

A = sybiosme · B = sybiosme

| rep | order | pick | chosen | evidence |
|---|---|---|---|---|
| 1 | a→a | tie | tie | Both frames display identical visual elements (logo, text, buttons, background) with no differences in design or content. |
| 2 | a→a | tie | tie | Both frames display identical visual elements including layout, text, colors, and graphics, making their visual identities indistinguishable. |
| 3 | a→a | tie | tie | Both frames show identical content, layout, and design elements, so neither has a stronger visual identity than the other. |

counts: {"tie":3}

## S1 (real)

A = house · B = sybiosme

| rep | order | pick | chosen | evidence |
|---|---|---|---|---|
| 1 | a→b | frame2 | sybiosme | Frame 2 has a large, bold brand name (SYBIOSME) and a distinctive dotted graphic that create a more memorable visual identity than Frame 1’s minimal design. |
| 1 | b→a | frame1 | sybiosme | Frame 1 has a distinct large bold text (SYBIOSME), unique dotted graphic, and consistent gray/orange color scheme, making it more recognizable than Frame 2’s generic layout. |
| 2 | a→b | frame2 | sybiosme | Frame 2 has a bold, unique dotted graphic and large, prominent typography ("SYBIOSME") that creates a more distinct and memorable visual identity compared to Frame 1’s minimal, generic design. |
| 2 | b→a | frame1 | sybiosme | Frame 1 has a large, prominent brand name (SYBIOSME) and a distinctive dotted graphic, creating a more memorable visual identity than Frame 2’s standard layout. |
| 3 | a→b | frame2 | sybiosme | Frame 2 has a large, bold brand name (SYBIOSME) and a distinctive stylized graphic, creating a more memorable and unique visual identity compared to Frame 1’s standard minimal design. |
| 3 | b→a | frame1 | sybiosme | Frame 1 has a large, bold brand name (SYBIOSME), a distinctive dotted graphic, and a unique color scheme (gray background with orange accents) that create a more memorable visual identity compared to Frame 2’s standard, minimal layout. |

counts: {"sybiosme":6}

## S2 (real)

A = house · B = switchblade-025

| rep | order | pick | chosen | evidence |
|---|---|---|---|---|
| 1 | a→b | frame2 | switchblade-025 | Frame 2 has a distinct, central star-like symbol that creates a more memorable visual identity compared to Frame 1’s generic landing page layout. |
| 1 | b→a | frame1 | switchblade-025 | Frame 1 has a distinct, memorable star-shaped icon with accompanying text, making it more visually unique than Frame 2’s generic landing page layout. |
| 2 | a→b | frame2 | switchblade-025 | Frame 2 has a large, unique star-like symbol as its central visual element, which is more distinctive than the generic layout and elements in Frame 1. |
| 2 | b→a | frame1 | switchblade-025 | Frame 1 has a unique, memorable star-like symbol as its central visual element, which is more distinctive than Frame 2’s generic SaaS landing page layout. |
| 3 | a→b | frame2 | switchblade-025 | Frame 2 has a large, unique star-like symbol as its central visual element, which is more distinctive than Frame 1’s standard SaaS landing page layout. |
| 3 | b→a | frame1 | switchblade-025 | Frame 1 has a unique, prominent star-shaped mark as its central visual element, making it more memorable than Frame 2's generic landing page layout. |

counts: {"switchblade-025":6}
