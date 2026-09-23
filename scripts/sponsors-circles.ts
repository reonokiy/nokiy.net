import fs from 'node:fs/promises'
import { hierarchy, pack } from 'd3-hierarchy'
import rawSponsors from '../temp/sponsors.json'

interface Sponsor {
  amount: number
}

interface LayoutNode {
  id: string
  amount?: number
  children?: LayoutNode[]
}

// The generated JSON may be empty; do not infer its element type as never.
const source: Sponsor[] = rawSponsors
const amountMax = Math.max(1, ...source.map(sponsor => sponsor.amount))
const RADIUS_MIN = 8
const RADIUS_MAX = 300

const sponsors = source
  .filter(sponsor => sponsor.amount > 0)
  .map((sponsor, idx) => ({
    id: `sponsor-${idx}`,
    radius: 0,
    position: {
      x: 0,
      y: 0,
    },
    ...sponsor,
  }))

const root = hierarchy<LayoutNode>({ children: sponsors, id: 'root' })
  .sum(d => 1 + lerp(RADIUS_MIN, RADIUS_MAX, (Math.max(0.1, d.amount || 0) / amountMax) ** 0.9))
  .sort((a, b) => (b.value || 0) - (a.value || 0))

const p = pack<LayoutNode>()
p.size([500, 500])
p.padding(2)
const circles = p(root).descendants().slice(1)

for (const circle of circles) {
  const id = circle.data.id
  const sponsor = sponsors.find(s => s.id === id)
  if (sponsor) {
    sponsor.position = { x: circle.x, y: circle.y }
    sponsor.radius = circle.r
  }
}

function lerp(a: number, b: number, t: number) {
  if (t < 0)
    return a
  return a + (b - a) * t
}

await fs.mkdir('src/data', { recursive: true })
await fs.writeFile('src/data/sponsors-circles.json', JSON.stringify(sponsors, null, 2))
