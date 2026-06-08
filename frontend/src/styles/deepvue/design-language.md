# Design Language: Screener - Deepvue

> Extracted from `https://deepvue.com/screener` on April 17, 2026
> 584 elements analyzed

This document describes the complete design language of the website. It is structured for AI/LLM consumption — use it to faithfully recreate the visual design in any framework.

## Color Palette

### Primary Colors

| Role | Hex | RGB | HSL | Usage Count |
|------|-----|-----|-----|-------------|
| Primary | `#2d3748` | rgb(45, 55, 72) | hsl(218, 23%, 23%) | 620 |
| Secondary | `#edeef6` | rgb(237, 238, 246) | hsl(233, 33%, 95%) | 20 |
| Accent | `#789af8` | rgb(120, 154, 248) | hsl(224, 90%, 72%) | 7 |

### Neutral Colors

| Hex | HSL | Usage Count |
|-----|-----|-------------|
| `#000000` | hsl(0, 0%, 0%) | 180 |
| `#ffffff` | hsl(0, 0%, 100%) | 145 |
| `#2c2a2a` | hsl(0, 2%, 17%) | 90 |
| `#929293` | hsl(240, 0%, 57%) | 54 |
| `#dbdbdb` | hsl(0, 0%, 86%) | 10 |
| `#5a5c69` | hsl(232, 8%, 38%) | 8 |
| `#c2c2c2` | hsl(0, 0%, 76%) | 8 |
| `#6e727d` | hsl(224, 6%, 46%) | 6 |

### Background Colors

Used on large-area elements: `#ffffff`, `#f8f9fc`, `#141519`, `#000000`

### Text Colors

Text color palette: `#000000`, `#2d3748`, `#6e727d`, `#ffffff`, `#4a5568`, `#2c2a2a`, `#718096`, `#929293`, `#1a202c`, `#8b8d98`

### Gradients

```css
background-image: linear-gradient(-45deg, rgb(255, 255, 255), rgb(237, 242, 247), rgb(255, 255, 255), rgb(247, 250, 252));
```

```css
background-image: linear-gradient(rgba(58, 117, 232, 0.03) 1px, rgba(0, 0, 0, 0) 1px), linear-gradient(90deg, rgba(58, 117, 232, 0.03) 1px, rgba(0, 0, 0, 0) 1px);
```

```css
background-image: radial-gradient(circle, rgb(58, 117, 232) 0%, rgba(0, 0, 0, 0) 70%);
```

### Full Color Inventory

| Hex | Contexts | Count |
|-----|----------|-------|
| `#2d3748` | text, border | 620 |
| `#000000` | text, border, background | 180 |
| `#ffffff` | background, text, border | 145 |
| `#2c2a2a` | text, border | 90 |
| `#929293` | text, border | 54 |
| `#edeef6` | border | 20 |
| `#4a5568` | text, border | 12 |
| `#dbdbdb` | border | 10 |
| `#dde4eb` | border | 10 |
| `#718096` | text, border | 8 |
| `#5a5c69` | text, border | 8 |
| `#c2c2c2` | text, border, background | 8 |
| `#789af8` | background, border, text | 7 |
| `#6e727d` | text, border | 6 |
| `#1a202c` | text, border | 2 |
| `#a1bafe` | border | 1 |
| `#141519` | background | 1 |
| `#ff0000` | background | 1 |

## Typography

### Font Families

- **Quicksand** — used for all (429 elements)
- **Times New Roman** — used for body (84 elements)
- **-apple-system** — used for body (58 elements)
- **Nimbus Regular** — used for body (6 elements)
- **system-ui** — used for body (6 elements)
- **sans-serif** — used for all (1 elements)

### Type Scale

| Size (px) | Size (rem) | Weight | Line Height | Letter Spacing | Used On |
|-----------|------------|--------|-------------|----------------|---------|
| 54px | 3.375rem | 700 | 65px | normal | h2 |
| 32px | 2rem | 400 | 51.2px | normal | p |
| 28px | 1.75rem | 700 | 42px | normal | h2, a, img, span |
| 24px | 1.5rem | 400 | 24px | normal | button, span |
| 20px | 1.25rem | 400 | 32px | normal | span, svg, title, path |
| 18px | 1.125rem | 400 | 28.8px | normal | a, h6 |
| 17px | 1.0625rem | 400 | 27.2px | normal | body, div, noscript, a |
| 16px | 1rem | 400 | 18.4px | normal | html, head, meta, title |
| 15px | 0.9375rem | 400 | 24px | normal | button, svg, circle, line |
| 14px | 0.875rem | 400 | 22.4px | normal | button, a, span, h4 |
| 13.6px | 0.85rem | 400 | 21.76px | normal | a |
| 11px | 0.6875rem | 400 | 16px | normal | li, a, div |

### Heading Scale

```css
h2 { font-size: 54px; font-weight: 700; line-height: 65px; }
h2 { font-size: 28px; font-weight: 700; line-height: 42px; }
h2 { font-size: 20px; font-weight: 400; line-height: 32px; }
h6 { font-size: 18px; font-weight: 400; line-height: 28.8px; }
h4 { font-size: 14px; font-weight: 400; line-height: 22.4px; }
```

### Body Text

```css
body { font-size: 17px; font-weight: 400; line-height: 27.2px; }
```

### Font Weights in Use

`400` (560x), `700` (17x), `600` (7x)

## Spacing

**Base unit:** 2px

| Token | Value | Rem |
|-------|-------|-----|
| spacing-4 | 4px | 0.25rem |
| spacing-7 | 7px | 0.4375rem |
| spacing-10 | 10px | 0.625rem |
| spacing-13 | 13px | 0.8125rem |
| spacing-16 | 16px | 1rem |
| spacing-19 | 19px | 1.1875rem |
| spacing-24 | 24px | 1.5rem |
| spacing-32 | 32px | 2rem |
| spacing-40 | 40px | 2.5rem |
| spacing-43 | 43px | 2.6875rem |
| spacing-60 | 60px | 3.75rem |
| spacing-64 | 64px | 4rem |
| spacing-80 | 80px | 5rem |
| spacing-158 | 158px | 9.875rem |

## Border Radii

| Label | Value | Count |
|-------|-------|-------|
| xs | 2px | 2 |
| md | 7px | 3 |
| lg | 12px | 2 |
| xl | 20px | 11 |
| full | 30px | 1 |
| full | 40px | 20 |
| full | 48px | 1 |
| full | 150px | 1 |

## Box Shadows

**xs** — blur: 0px
```css
box-shadow: rgba(255, 255, 255, 0) 0px 0px 0px -7px;
```

**xs** — blur: 0px
```css
box-shadow: rgba(0, 0, 0, 0) 0px 0px 0px -7px;
```

**sm** — blur: 3px
```css
box-shadow: rgba(0, 0, 0, 0.15) 0px 1px 3px 0px, rgba(0, 0, 0, 0.1) 0px 0px 20px 0px;
```

**md** — blur: 8px
```css
box-shadow: rgba(0, 0, 0, 0.5) 0px 0px 8px 0px;
```

**lg** — blur: 30px
```css
box-shadow: rgba(120, 154, 248, 0.37) 5px 5px 30px 1px;
```

**lg** — blur: 30px
```css
box-shadow: rgba(219, 186, 253, 0.28) 5px 5px 30px -1px;
```

**xl** — blur: 32px
```css
box-shadow: rgba(0, 0, 0, 0.1) 0px 0px 32px 0px;
```

## CSS Custom Properties

### Colors

```css
--wp-block-synced-color: #7a00df;
--wp-block-synced-color--rgb: 122,0,223;
--wp-bound-block-color: var(--wp-block-synced-color);
--wp-admin-theme-color: #007cba;
--wp-admin-theme-color--rgb: 0,124,186;
--wp-admin-theme-color-darker-10: #006ba1;
--wp-admin-theme-color-darker-10--rgb: 0,107,160.5;
--wp-admin-theme-color-darker-20: #005a87;
--wp-admin-theme-color-darker-20--rgb: 0,90,135;
--wp-admin-border-width-focus: 2px;
--wp--preset--color--black: #000000;
--wp--preset--color--cyan-bluish-gray: #abb8c3;
--wp--preset--color--white: #ffffff;
--wp--preset--color--pale-pink: #f78da7;
--wp--preset--color--vivid-red: #cf2e2e;
--wp--preset--color--luminous-vivid-orange: #ff6900;
--wp--preset--color--luminous-vivid-amber: #fcb900;
--wp--preset--color--light-green-cyan: #7bdcb5;
--wp--preset--color--vivid-green-cyan: #00d084;
--wp--preset--color--pale-cyan-blue: #8ed1fc;
--wp--preset--color--vivid-cyan-blue: #0693e3;
--wp--preset--color--vivid-purple: #9b51e0;
--wp--preset--color--theme-palette-1: var(--global-palette1);
--wp--preset--color--theme-palette-2: var(--global-palette2);
--wp--preset--color--theme-palette-3: var(--global-palette3);
--wp--preset--color--theme-palette-4: var(--global-palette4);
--wp--preset--color--theme-palette-5: var(--global-palette5);
--wp--preset--color--theme-palette-6: var(--global-palette6);
--wp--preset--color--theme-palette-7: var(--global-palette7);
--wp--preset--color--theme-palette-8: var(--global-palette8);
--wp--preset--color--theme-palette-9: var(--global-palette9);
--wp--preset--color--theme-palette-10: var(--global-palette10);
--wp--preset--color--theme-palette-11: var(--global-palette11);
--wp--preset--color--theme-palette-12: var(--global-palette12);
--wp--preset--color--theme-palette-13: var(--global-palette13);
--wp--preset--color--theme-palette-14: var(--global-palette14);
--wp--preset--color--theme-palette-15: var(--global-palette15);
--global-palette-btn-bg: var(--global-palette2);
--global-palette-btn-bg-hover: var(--global-palette2);
--global-palette-btn-sec-bg: var(--global-palette7);
--global-palette-btn-sec-bg-hover: var(--global-palette2);
--global-primary-nav-font-family: Quicksand, sans-serif;
```

### Spacing

```css
--wp--preset--font-size--normal: 16px;
--wp--preset--font-size--huge: 42px;
--wp--preset--font-size--small: var(--global-font-size-small);
--wp--preset--font-size--medium: var(--global-font-size-medium);
--wp--preset--font-size--large: var(--global-font-size-large);
--wp--preset--font-size--x-large: 42px;
--wp--preset--font-size--larger: var(--global-font-size-larger);
--wp--preset--font-size--xxlarge: var(--global-font-size-xxlarge);
--wp--preset--spacing--20: 0.44rem;
--wp--preset--spacing--30: 0.67rem;
--wp--preset--spacing--40: 1rem;
--wp--preset--spacing--50: 1.5rem;
--wp--preset--spacing--60: 2.25rem;
--wp--preset--spacing--70: 3.38rem;
--wp--preset--spacing--80: 5.06rem;
--wp--style--global--content-size: var(--global-calc-content-width);
--wp--style--global--wide-size: var(--global-calc-wide-content-width);
--global-xs-spacing: 1em;
--global-sm-spacing: 1.5rem;
--global-md-spacing: 2rem;
--global-lg-spacing: 2.5em;
--global-xl-spacing: 3.5em;
--global-xxl-spacing: 5rem;
--global-edge-spacing: 1.5rem;
--global-boxed-spacing: 2rem;
--global-font-size-small: clamp(0.8rem, 0.73rem + 0.217vw, 0.9rem);
--global-font-size-medium: clamp(1.1rem, 0.995rem + 0.326vw, 1.25rem);
--global-font-size-large: clamp(1.75rem, 1.576rem + 0.543vw, 2rem);
--global-font-size-larger: clamp(2rem, 1.6rem + 1vw, 2.5rem);
--global-font-size-xxlarge: clamp(2.25rem, 1.728rem + 1.63vw, 3rem);
--global-content-edge-padding: 1.5rem;
--global-kb-font-size-sm: clamp(0.8rem, 0.73rem + 0.217vw, 0.9rem);
--global-kb-font-size-md: clamp(1.1rem, 0.995rem + 0.326vw, 1.25rem);
--global-kb-font-size-lg: clamp(1.75rem, 1.576rem + 0.543vw, 2rem);
--global-kb-font-size-xl: clamp(2.25rem, 1.728rem + 1.63vw, 3rem);
--global-kb-font-size-xxl: clamp(2.5rem, 1.456rem + 3.26vw, 4rem);
--global-kb-font-size-xxxl: clamp(2.75rem, 0.489rem + 7.065vw, 6rem);
--gleap-margin-top: 50px;
```

### Typography

```css
--global-body-font-family: Quicksand, sans-serif;
--global-heading-font-family: Quicksand, sans-serif;
--global-fallback-font: sans-serif;
--global-display-fallback-font: sans-serif;
```

### Shadows

```css
--wp--preset--shadow--natural: 6px 6px 9px rgba(0, 0, 0, 0.2);
--wp--preset--shadow--deep: 12px 12px 50px rgba(0, 0, 0, 0.4);
--wp--preset--shadow--sharp: 6px 6px 0px rgba(0, 0, 0, 0.2);
--wp--preset--shadow--outlined: 6px 6px 0px -3px rgb(255, 255, 255), 6px 6px rgb(0, 0, 0);
--wp--preset--shadow--crisp: 6px 6px 0px rgb(0, 0, 0);
```

### Other

```css
--wp-editor-canvas-background: #ddd;
--wp--preset--aspect-ratio--square: 1;
--wp--preset--aspect-ratio--4-3: 4/3;
--wp--preset--aspect-ratio--3-4: 3/4;
--wp--preset--aspect-ratio--3-2: 3/2;
--wp--preset--aspect-ratio--2-3: 2/3;
--wp--preset--aspect-ratio--16-9: 16/9;
--wp--preset--aspect-ratio--9-16: 9/16;
--wp--preset--gradient--vivid-cyan-blue-to-vivid-purple: linear-gradient(135deg,rgb(6,147,227) 0%,rgb(155,81,224) 100%);
--wp--preset--gradient--light-green-cyan-to-vivid-green-cyan: linear-gradient(135deg,rgb(122,220,180) 0%,rgb(0,208,130) 100%);
--wp--preset--gradient--luminous-vivid-amber-to-luminous-vivid-orange: linear-gradient(135deg,rgb(252,185,0) 0%,rgb(255,105,0) 100%);
--wp--preset--gradient--luminous-vivid-orange-to-vivid-red: linear-gradient(135deg,rgb(255,105,0) 0%,rgb(207,46,46) 100%);
--wp--preset--gradient--very-light-gray-to-cyan-bluish-gray: linear-gradient(135deg,rgb(238,238,238) 0%,rgb(169,184,195) 100%);
--wp--preset--gradient--cool-to-warm-spectrum: linear-gradient(135deg,rgb(74,234,220) 0%,rgb(151,120,209) 20%,rgb(207,42,186) 40%,rgb(238,44,130) 60%,rgb(251,105,98) 80%,rgb(254,248,76) 100%);
--wp--preset--gradient--blush-light-purple: linear-gradient(135deg,rgb(255,206,236) 0%,rgb(152,150,240) 100%);
--wp--preset--gradient--blush-bordeaux: linear-gradient(135deg,rgb(254,205,165) 0%,rgb(254,45,45) 50%,rgb(107,0,62) 100%);
--wp--preset--gradient--luminous-dusk: linear-gradient(135deg,rgb(255,203,112) 0%,rgb(199,81,192) 50%,rgb(65,88,208) 100%);
--wp--preset--gradient--pale-ocean: linear-gradient(135deg,rgb(255,245,203) 0%,rgb(182,227,212) 50%,rgb(51,167,181) 100%);
--wp--preset--gradient--electric-grass: linear-gradient(135deg,rgb(202,248,128) 0%,rgb(113,206,126) 100%);
--wp--preset--gradient--midnight: linear-gradient(135deg,rgb(2,3,129) 0%,rgb(40,116,252) 100%);
--global-gray-400: #CBD5E0;
--global-gray-500: #A0AEC0;
--global-palette1: #789af8;
--global-palette2: #789af8;
--global-palette3: #1A202C;
--global-palette4: #2D3748;
--global-palette5: #4A5568;
--global-palette6: #718096;
--global-palette7: #EDF2F7;
--global-palette8: #F7FAFC;
--global-palette9: #FFFFFF;
--global-palette10: oklch(from var(--global-palette1) calc(l + 0.10 * (1 - l)) calc(c * 1.00) calc(h + 180) / 100%);
--global-palette11: #13612e;
--global-palette12: #1159af;
--global-palette13: #b82105;
--global-palette14: #f7630c;
--global-palette15: #f5a524;
--global-palette9rgb: 255, 255, 255;
--global-palette-highlight: var(--global-palette2);
--global-palette-highlight-alt: var(--global-palette2);
--global-palette-highlight-alt2: var(--global-palette9);
--global-palette-btn: var(--global-palette9);
--global-palette-btn-hover: var(--global-palette9);
--global-palette-btn-sec: var(--global-palette3);
--global-palette-btn-sec-hover: var(--global-palette9);
--global-content-width: 1290px;
--global-content-wide-width: calc(1290px + 230px);
--global-content-narrow-width: 842px;
--global-calc-content-width: calc(1290px - var(--global-content-edge-padding) - var(--global-content-edge-padding) );
--glvh: 8px;
--scrollbar-offset: 0px;
```

## Breakpoints

| Name | Value | Type |
|------|-------|------|
| sm | 450px | max-width |
| sm | 480px | max-width |
| sm | 540px | max-width |
| sm | 576px | min-width |
| sm | 600px | max-width |
| sm | 640px | min-width |
| md | 719px | max-width |
| md | 720px | min-width |
| md | 767px | max-width |
| md | 768px | max-width |
| md | 781px | max-width |
| md | 782px | min-width |
| md | 783px | min-width |
| lg | 968px | max-width |
| lg | 1024px | max-width |
| lg | 1025px | min-width |
| 1102px | 1102px | min-width |
| 1200px | 1200px | max-width |
| 1366px | 1366px | max-width |
| 2xl | 1520px | min-width |

## Transitions & Animations

**Easing functions:** `linear`, `ease`, `cubic-bezier(0.25, 0.1, 0.25, 1)`, `cubic-bezier(0.77, 0.2, 0.05, 1)`

**Durations:** `0.1s`, `0.2s`, `0.3s`, `0.4s`, `0.25s`, `0s`

### Common Transitions

```css
transition: all;
transition: 0.1s linear;
transition: 0.2s ease-in-out;
transition: 0.2s;
transition: 0.3s;
transition: opacity 0.2s ease-in-out;
transition: transform 0.4s, boxshadow 0.3s, border 0.3s, borderRadius 0.3s, background 0.3s;
transition: opacity 0.4s cubic-bezier(0.25, 0.1, 0.25, 1), transform 0.4s cubic-bezier(0.25, 0.1, 0.25, 1);
transition: 0.3s ease-in-out;
transition: opacity 0.3s;
```

### Keyframe Animations

**gradient**
```css
@keyframes gradient {
  0% { background-position: 0px 50%; }
  50% { background-position: 100% 50%; }
  100% { background-position: 0px 50%; }
}
```

**show-content-image**
```css
@keyframes show-content-image {
  0% { visibility: hidden; }
  99% { visibility: hidden; }
  100% { visibility: visible; }
}
```

**turn-on-visibility**
```css
@keyframes turn-on-visibility {
  0% { opacity: 0; }
  100% { opacity: 1; }
}
```

**turn-off-visibility**
```css
@keyframes turn-off-visibility {
  0% { opacity: 1; visibility: visible; }
  99% { opacity: 0; visibility: visible; }
  100% { opacity: 0; visibility: hidden; }
}
```

**lightbox-zoom-in**
```css
@keyframes lightbox-zoom-in {
  0% { transform: translate(calc((-100vw + var(--wp--lightbox-scrollbar-width))/2 + var(--wp--lightbox-initial-left-position)),calc(-50vh + var(--wp--lightbox-initial-top-position))) scale(var(--wp--lightbox-scale)); }
  100% { transform: translate(-50%, -50%) scale(1); }
}
```

**lightbox-zoom-out**
```css
@keyframes lightbox-zoom-out {
  0% { transform: translate(-50%, -50%) scale(1); visibility: visible; }
  99% { visibility: visible; }
  100% { transform: translate(calc((-100vw + var(--wp--lightbox-scrollbar-width))/2 + var(--wp--lightbox-initial-left-position)),calc(-50vh + var(--wp--lightbox-initial-top-position))) scale(var(--wp--lightbox-scale)); visibility: hidden; }
}
```

**overlay-menu__fade-in-animation**
```css
@keyframes overlay-menu__fade-in-animation {
  0% { opacity: 0; transform: translateY(0.5em); }
  100% { opacity: 1; transform: translateY(0px); }
}
```

**rotate360**
```css
@keyframes rotate360 {
  100% { transform: rotate(360deg); }
}
```

**exist**
```css
@keyframes exist {
  100% { width: 15px; height: 15px; margin: -8px 5px 0px 0px; }
}
```

**slbOverlay**
```css
@keyframes slbOverlay {
  0% { opacity: 0; }
  100% { opacity: 0.7; }
}
```

## Component Patterns

Detected UI component patterns and their most common styles:

### Buttons (15 instances)

```css
.button {
  background-color: rgb(248, 249, 252);
  color: rgb(44, 42, 42);
  font-size: 14px;
  font-weight: 400;
  padding-top: 10px;
  padding-right: 24px;
  border-radius: 40px;
}
```

### Cards (2 instances)

```css
.card {
  background-color: rgb(255, 255, 255);
  border-radius: 0px;
  box-shadow: rgba(0, 0, 0, 0.15) 0px 1px 3px 0px, rgba(0, 0, 0, 0.1) 0px 0px 20px 0px;
  padding-top: 0px;
  padding-right: 0px;
}
```

### Inputs (3 instances)

```css
.input {
  background-color: rgb(255, 255, 255);
  color: rgb(45, 55, 72);
  border-color: rgb(45, 55, 72);
  border-radius: 0px;
  font-size: 17px;
  padding-top: 0px;
  padding-right: 0px;
}
```

### Links (81 instances)

```css
.link {
  color: rgb(45, 55, 72);
  font-size: 17px;
  font-weight: 400;
}
```

### Navigation (43 instances)

```css
.navigatio {
  background-color: rgb(255, 255, 255);
  color: rgb(45, 55, 72);
  padding-top: 0px;
  padding-bottom: 0px;
  padding-left: 0px;
  padding-right: 0px;
  position: static;
  box-shadow: rgba(120, 154, 248, 0.37) 5px 5px 30px 1px;
}
```

### Footer (37 instances)

```css
.foote {
  background-color: rgb(255, 255, 255);
  color: rgb(255, 255, 255);
  padding-top: 0px;
  padding-bottom: 0px;
  font-size: 17px;
}
```

### Modals (17 instances)

```css
.modal {
  background-color: rgba(0, 0, 0, 0.4);
  border-radius: 0px;
  padding-top: 0px;
  padding-right: 0px;
  max-width: 95%;
}
```

### Dropdowns (14 instances)

```css
.dropdown {
  border-radius: 0px;
  border-color: rgb(45, 55, 72);
  padding-top: 0px;
}
```

## Layout System

**7 grid containers** and **107 flex containers** detected.

### Container Widths

| Max Width | Padding |
|-----------|---------|
| 1290px | 24px |
| 1344px | 0px |
| 1600px | 40px |

### Grid Column Patterns

| Columns | Usage Count |
|---------|-------------|
| 2-column | 3x |
| 3-column | 2x |
| 1-column | 1x |
| 5-column | 1x |

### Grid Templates

```css
grid-template-columns: 1280px;
gap: 32px;
grid-template-columns: 880px 368px;
gap: 16px 32px;
grid-template-columns: 282.656px 282.672px 282.656px;
gap: 32px 16px;
grid-template-columns: 320px 160px 160px 160px 160px;
gap: 60px;
grid-template-columns: 816px 432px;
gap: 32px;
```

### Flex Patterns

| Direction/Wrap | Count |
|----------------|-------|
| column/nowrap | 42x |
| row/nowrap | 41x |
| row/wrap | 24x |

**Gap values:** `12px`, `16px`, `16px 32px`, `17px`, `24px`, `32px`, `32px 16px`, `60px`, `8px`, `normal 0px`, `normal 16px`

## Accessibility (WCAG 2.1)

**Overall Score: 80%** — 35 passing, 9 failing color pairs

### Failing Color Pairs

| Foreground | Background | Ratio | Level | Used On |
|------------|------------|-------|-------|---------|
| `#ffffff` | `#789af8` | 2.7:1 | FAIL | a, span (2x) |
| `#8b8d98` | `#ffffff` | 3.3:1 | FAIL | a (2x) |
| `#2d3748` | `#000000` | 1.75:1 | FAIL | div (2x) |
| `#789af8` | `#ffffff` | 2.7:1 | FAIL | a (2x) |
| `#ffffff` | `#ff0000` | 4:1 | FAIL | div (1x) |

### Passing Color Pairs

| Foreground | Background | Ratio | Level |
|------------|------------|-------|-------|
| `#2c2a2a` | `#ffffff` | 14.27:1 | AAA |
| `#2d3748` | `#f8f9fc` | 11.39:1 | AAA |
| `#2c2a2a` | `#f8f9fc` | 13.55:1 | AAA |
| `#2d3748` | `#ffffff` | 11.99:1 | AAA |
| `#ffffff` | `#141519` | 18.24:1 | AAA |
| `#000000` | `#ffffff` | 21:1 | AAA |

## Design System Score

**Overall: 69/100 (Grade: D)**

| Category | Score |
|----------|-------|
| Color Discipline | 70/100 |
| Typography Consistency | 40/100 |
| Spacing System | 80/100 |
| Shadow Consistency | 75/100 |
| Border Radius Consistency | 65/100 |
| Accessibility | 80/100 |
| CSS Tokenization | 100/100 |

**Strengths:** Good CSS variable tokenization

**Issues:**
- 6 font families — consider limiting to 2 (heading + body)
- 12 distinct font sizes — consider a tighter type scale
- 9 WCAG contrast failures

## Gradients

**4 unique gradients** detected.

| Type | Direction | Stops | Classification |
|------|-----------|-------|----------------|
| linear | — | 5 | complex |
| linear | — | 2 | brand |
| linear | 90deg | 2 | brand |
| radial | circle | 2 | brand |

```css
background: linear-gradient(-45deg, rgb(255, 255, 255), rgb(237, 242, 247), rgb(255, 255, 255), rgb(247, 250, 252));
background: linear-gradient(rgba(58, 117, 232, 0.03) 1px, rgba(0, 0, 0, 0) 1px);
background: linear-gradient(90deg, rgba(58, 117, 232, 0.03) 1px, rgba(0, 0, 0, 0) 1px);
background: radial-gradient(circle, rgb(58, 117, 232) 0%, rgba(0, 0, 0, 0) 70%);
```

## Z-Index Map

**10 unique z-index values** across 3 layers.

| Layer | Range | Elements |
|-------|-------|----------|
| modal | 9989,2147483630 | div.g.o.2.4.1.7.2.4.9.4.6.4. .g.o.6.1.3.3.0.5.1.5.5, div.g.o.2.4.1.7.2.4.9.4.6.4. .g.o.4.7.1.5.8.3.5.0.6, div.g.o.2.4.1.7.2.4.9.4.6.4. .g.o.3.9.2.1.3.6.6.3.9.3 |
| sticky | 10,11 | a.k.b.-.s.e.c.t.i.o.n.-.l.i.n.k.-.o.v.e.r.l.a.y, a.k.b.-.s.e.c.t.i.o.n.-.l.i.n.k.-.o.v.e.r.l.a.y, a.k.b.-.s.e.c.t.i.o.n.-.l.i.n.k.-.o.v.e.r.l.a.y |
| base | -1,3 | div.d.v.-.f.o.o.t.e.r.-.b.g, div.g.o.1.6.3.2.9.4.9.0.4.9, div.k.t.-.r.o.w.-.c.o.l.u.m.n.-.w.r.a.p. .k.t.-.h.a.s.-.1.-.c.o.l.u.m.n.s. .k.t.-.r.o.w.-.l.a.y.o.u.t.-.e.q.u.a.l. .k.t.-.t.a.b.-.l.a.y.o.u.t.-.i.n.h.e.r.i.t. .k.t.-.m.o.b.i.l.e.-.l.a.y.o.u.t.-.r.o.w. .k.t.-.r.o.w.-.v.a.l.i.g.n.-.t.o.p |

**Issues:**
- [object Object]

## SVG Icons

**3 unique SVG icons** detected. Dominant style: **filled**.

| Size Class | Count |
|------------|-------|
| xs | 1 |
| md | 2 |

**Icon colors:** `currentColor`, `rgb(139, 141, 152)`

## Font Files

| Family | Source | Weights | Styles |
|--------|--------|---------|--------|
| Quicksand | self-hosted | 400, 600, 700 | normal |

## Image Style Patterns

| Pattern | Count | Key Styles |
|---------|-------|------------|
| general | 10 | objectFit: cover, borderRadius: 0px, shape: square |
| thumbnail | 2 | objectFit: fill, borderRadius: 0px, shape: square |

**Aspect ratios:** 16:9 (10x), 2.99:1 (1x), 1:1 (1x)

## Quick Start

To recreate this design in a new project:

1. **Install fonts:** Add `Quicksand` from Google Fonts or your font provider
2. **Import CSS variables:** Copy `variables.css` into your project
3. **Tailwind users:** Use the generated `tailwind.config.js` to extend your theme
4. **Design tokens:** Import `design-tokens.json` for tooling integration
