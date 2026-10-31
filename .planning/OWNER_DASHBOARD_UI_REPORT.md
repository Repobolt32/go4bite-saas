# Go4bite Owner Dashboard — UI Design System Report

> Extracted from `src/app/admin/` and `src/components/owner/`

---

## 1. Color Palette

### Brand Colors

| Token | Hex | Usage |
|-------|-----|-------|
| `--color-primary` | `#E11D48` | Rose 600 — buttons, accents, badges, active nav |
| `--color-primary-dark` | `#BE123C` | Rose 700 — hover states |
| `--color-primary-light` | `#FB7185` | Rose 400 — light tints, `primary/10`, `primary/5` |
| `--color-accent` | `#10B981` | Emerald 500 — success, "online", settled badges |
| `--color-accent-dark` | `#059669` | Emerald 600 — accent hover |

### Neutral / Grey Palette (Tailwind `slate-*`)

| Token | Hex | Role |
|-------|-----|------|
| `slate-50` | `#f8fafc` | Card backgrounds, toggle bg, table alt rows, empty states |
| `slate-100` | `#f1f5f9` | Borders (`border-slate-100`), dividers, sidebar border |
| `slate-200` | `#e2e8f0` | Dashed borders, skeleton loaders, input borders |
| `slate-300` | `#cbd5e1` | Disabled icons, chevron arrows, placeholder borders |
| `slate-400` | `#94a3b8` | Section headers, labels (`text-[9px] uppercase tracking-widest`), timestamps |
| `slate-500` | `#64748b` | Secondary text, nav inactive items |
| `slate-600` | `#475569` | Item tags, table cell text, address text |
| `slate-800` | `#1e293b` | Primary text, headings, strong labels |
| `slate-900` | `#0f172a` | Darkest text, sidebar overlay `slate-900/60` |

### Status Colors

| Status | Background | Text | Border |
|--------|------------|------|--------|
| `confirmed` / `placed` | `red-50` `#fef2f2` | `red-600` `#dc2626` | `red-200` `#fecaca` |
| `preparing` | `yellow-50` `#fefce8` | `yellow-600` `#ca8a04` | `yellow-100` `#fef08a` |
| `ready` | `amber-50` `#fffbeb` | `amber-600` `#d97706` | `amber-100` `#fef3c7` |
| `out_for_delivery` | `orange-50` `#fff7ed` | `orange-600` `#ea580c` | `orange-100` `#ffedd5` |
| `delivered` | `green-50` `#f0fdf4` | `green-600` `#16a34a` | `green-100` `#dcfce7` |
| `cancelled` | `gray-50` `#f9fafb` | `gray-500` `#6b7280` | `gray-200` `#e5e7eb` |

### Dark Theme Tokens (Zomato-style, for consumer side)

| Token | Hex |
|-------|-----|
| `--color-z-bg` | `#1C1C1C` |
| `--color-z-surface` | `#252525` |
| `--color-z-surface-elevated` | `#2C2C2C` |
| `--color-z-border` | `#363636` |
| `--color-z-text-primary` | `#FFFFFF` |
| `--color-z-text-secondary` | `#9C9C9C` |
| `--color-z-text-tertiary` | `#696969` |
| `--color-z-red` | `#E23744` |
| `--color-z-green` | `#3AB757` |
| `--color-z-gold` | `#F3C117` |

### Surfaces

| Token | Hex / Value |
|-------|-------------|
| `--color-surface` | `#ffffff` |
| `--color-surface-glass` | `rgba(255, 255, 255, 0.7)` |
| `--color-surface-muted` | `#f8fafc` |
| `--background` | `#f8fafc` |
| `--foreground` | `#0f172a` |

---

## 2. Typography

### Font Families

| Token | Value |
|-------|-------|
| `--font-sans` | Inter (system-ui fallback) |
| `--font-mono` | "Fira Code", monospace |

### Type Scale (Tailwind classes used)

| Usage | Classes | Example |
|-------|---------|---------|
| Page title | `text-3xl font-black tracking-tight` | "Owner Dashboard" |
| Section header | `text-sm font-black uppercase tracking-[0.2em]` | "Kitchen (3)" |
| Card title | `text-sm font-black` | Customer name |
| Card meta | `text-[10px] font-bold` | Phone, address |
| Status badge | `text-[9px] font-black uppercase tracking-widest` | "PREPARING" |
| Label (tiny) | `text-[9px] font-black uppercase tracking-widest text-slate-400` | "DELIVERY", "STATUS" |
| Table header | `text-[10px] font-black uppercase tracking-widest text-slate-400` | Column headers |
| Table cell | `text-sm font-bold` or `text-xs font-bold` | Data cells |
| Button text | `text-[10px] font-black uppercase tracking-widest` | "ACCEPT (5 MIN)" |

### Key Pattern

- **Nearly all text is uppercase** with wide letter-spacing (`tracking-widest` or `tracking-[0.2em]`)
- **Font weights**: `font-black` (900) for headers/badges, `font-bold` (700) for body, `font-semibold` for button utilities
- **Mono font** used for: order IDs (`font-mono`), prep timers, price amounts, table data

---

## 3. Layout & Spacing

### Grid / Page Structure

```
┌──────────────────────────────────────────┐
│  Sidebar (w-72)  │  Main Content         │
│  bg-white        │  bg-[#F8F9FA]         │
│  fixed/sticky    │  flex-1               │
│  border-r        │  max-w-7xl mx-auto    │
│  p-6             │  p-4 md:p-10          │
└──────────────────────────────────────────┘
```

### Key Spacing Values

| Element | Spacing |
|---------|---------|
| Sidebar padding | `p-6` (24px) |
| Nav items gap | `space-y-2` (8px) |
| Nav item padding | `px-4 py-3.5` |
| Content area | `p-4 md:p-10` |
| Section gap | `space-y-8` or `space-y-12` |
| Card padding | `p-6` (24px) |
| Card internal gap | `gap-4` (16px) |
| Table cell padding | `px-6 py-3` |
| Badge padding | `px-3 py-1` or `px-4 py-1.5` |
| Button padding | `px-6 py-2.5` |

### Border Radius

| Element | Radius |
|---------|--------|
| `--radius-bento` | `2rem` |
| `--radius-glass` | `1.5rem` |
| Sidebar nav items | `rounded-2xl` (16px) |
| Cards | Uses `.glass-card` class |
| Badges | `rounded-full` |
| Buttons | `rounded-xl` (12px) |
| Inputs | `rounded-lg` (8px) |
| Toggle | `rounded-full` |
| Empty states | `rounded-[2.5rem]` (40px) |

---

## 4. Component Patterns

### Glass Card (`.glass-card`)

Used for: Order cards, rider payout tables, settlement history, loading skeletons

```css
/* Applied via class */
.glass-card {
  background: white;
  border: 1px solid #f1f5f9;  /* slate-100 */
  border-radius: 1.5rem;      /* or custom */
  box-shadow: 0 4px 6px -1px rgba(0,0,0,0.1);
}
```

### Order Card Structure

```
┌─────────────────────────────────────────┐
│  [#ID]  [STATUS BADGE]  [PREP TIMER]   │  ← Header row
│  Customer Name                          │
│  📞 Phone                               │
├─────────────────────────────────────────┤
│  [1x Biryani] [2x Naan] ...            │  ← Item tags
├─────────────────────────────────────────┤
│  📍 Address              INR 450        │  ← Delivery info
├─────────────────────────────────────────┤
│  [🚴 Rider Panel]                       │  ← Rider status
├─────────────────────────────────────────┤
│  [✅ Accept (5 min)]                    │  ← Action buttons
└─────────────────────────────────────────┘
```

### Button Styles

| Action | Style |
|--------|-------|
| Accept order | `bg-green-500 hover:bg-green-600 text-white` |
| Food Ready | `bg-emerald-50 text-emerald-600 border border-emerald-100 hover:bg-emerald-600 hover:text-white` |
| Dispatch | `bg-blue-500 hover:bg-blue-600 text-white` |
| Settle | `bg-primary hover:bg-primary/90 text-white` |
| Cancel/Delete | `text-slate-300 hover:text-red-500 hover:bg-red-50` |

### Toggle Switch

```css
/* Online/Offline toggle */
w-12 h-6 rounded-full
ON:  bg-green-500
OFF: bg-red-500 (owner) / bg-slate-300 (admin)
Knob: w-4 h-4 bg-white rounded-full shadow-sm
```

### Notification Bell

- Badge: `min-w-5 h-5 px-1.5 bg-primary text-white rounded-full border-2 border-white`
- Bell button: `w-10 h-10 rounded-xl border`
- Dropdown: `w-80 sm:w-96 bg-white border border-slate-100 rounded-2xl shadow-xl`

---

## 5. Visual Effects

### Backdrop Blur

- Header: `bg-white/80 backdrop-blur-md`
- Mobile sidebar overlay: `bg-slate-900/60 backdrop-blur-sm`

### Shadows

| Level | Usage |
|-------|-------|
| `shadow-md` | Cards, sidebar elements |
| `shadow-xl shadow-primary/20` | Active nav item |
| `shadow-xl shadow-slate-200/80` | Bell dropdown |
| `shadow-2xl shadow-red-500/10` | New order popup |
| `shadow-lg` | Admin avatar, primary buttons |

### Animations

| Animation | Implementation |
|-----------|---------------|
| Page transitions | `motion.div` with `opacity: 0→1, y: 10→0` |
| Card enter/exit | `motion.div` with `x: -20→0` / `scale: 0.95` |
| Pulse | `animate-pulse` on bell icon, urgent timer |
| Bell sound | Web Audio API oscillator (587Hz → 880Hz) |
| Layout shifts | `layout` prop on `motion.div` for smooth reorder |
| Spin | `animate-spin` on loading spinner |

---

## 6. Icon Set

**Library:** `lucide-react`

| Icon | Usage |
|------|-------|
| `ShoppingBag` | Logo, orders nav |
| `Bell` | Notifications, new order alert |
| `ChefHat` | Kitchen section, menu editor |
| `Truck` | Dispatched/out for delivery |
| `Bike` | Rider panel, rider nav |
| `BarChart3` | Reports nav |
| `History` | Settlements nav |
| `Tag` | Offers nav |
| `AlertTriangle` | Cancelled orders |
| `CheckCircle2` | Accept/ready actions |
| `Clock` | Timers, prep countdown |
| `MapPin` | Delivery address |
| `Phone` | Call customer |
| `MessageSquare` | Help request |
| `LogOut` | Logout button |
| `Menu` / `X` | Mobile sidebar |
| `ChevronRight` | Nav arrows, links |
| `ExternalLink` | Order link in bell |
| `Search` | Search inputs |
| `Trash2` / `XCircle` | Delete/cancel actions |

---

## 7. Responsive Breakpoints

| Breakpoint | Behavior |
|------------|----------|
| `< lg` | Sidebar hidden, hamburger menu visible, stacked layout |
| `lg+` | Sidebar sticky, grid layouts |
| `sm+` | Status labels visible, side-by-side layouts |
| `md+` | Header search + controls spread, larger padding |
| `xl+` | Full table columns visible, delivery address shown |

---

## 8. Grey Color Assessment & Recommendation

### Current Grey Usage

The dashboard uses Tailwind's `slate-*` palette extensively:

| Class | Hex | Where Used |
|-------|-----|------------|
| `bg-slate-50` | `#f8fafc` | Card backgrounds, empty states, toggle bg, table alt rows |
| `border-slate-100` | `#f1f5f9` | Card borders, dividers, sidebar border |
| `bg-[#F8F9FA]` | `#F8F9FA` | Main page background |

### Issue

The `slate-50` (`#f8fafc`) is **very light** — almost white. On white card backgrounds (`#ffffff`), the contrast is nearly invisible. This makes:
- Empty state boxes blend into the background
- Table alternating rows barely distinguishable
- Toggle backgrounds invisible against white cards

### Recommended Darkening (~5% darker)

| Original | Hex | Proposed | Hex | Change |
|----------|-----|----------|-----|--------|
| `bg-slate-50` | `#f8fafc` | Custom grey | `#eef1f5` | ~5% darker |
| `border-slate-100` | `#f1f5f9` | Custom grey | `#e4e8ed` | ~5% darker |
| `bg-[#F8F9FA]` | `#F8F9FA` | Custom grey | `#eef0f4` | ~5% darker |

### CSS Implementation

Add to `globals.css`:

```css
@theme {
  /* Existing tokens... */
  
  /* Darkened greys for better contrast */
  --color-grey-50: #eef1f5;    /* was slate-50 #f8fafc */
  --color-grey-100: #e4e8ed;   /* was slate-100 #f1f5f9 */
  --color-grey-bg: #eef0f4;    /* was #F8F9FA */
}
```

Then replace in components:
- `bg-slate-50` → `bg-grey-50`
- `border-slate-100` → `border-grey-100`
- `bg-[#F8F9FA]` → `bg-grey-bg`

---

## 9. Summary — Design DNA

| Property | Value |
|----------|-------|
| **Style** | Clean, minimal, data-dense dashboard |
| **Primary** | Rose 600 `#E11D48` (bold red) |
| **Background** | Near-white `#F8F9FA` |
| **Cards** | White glass, subtle slate borders |
| **Typography** | Inter, uppercase-heavy, wide tracking |
| **Font weights** | 900 (black) for emphasis, 700 (bold) for data |
| **Border radius** | 12-16px for cards, full for badges |
| **Shadows** | Subtle, layered, primary-tinted |
| **Animations** | Framer Motion, layout animations, pulse |
| **Icons** | Lucide React, 20px default |
| **Responsive** | Mobile sidebar, stacked → grid |
