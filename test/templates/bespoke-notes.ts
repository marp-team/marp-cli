import { Marp } from '@marp-team/marp-core'
import { bespoke } from '../../src/templates'

// #701: presenter notes stay in the HTML even though the deck hides them.
// --bespoke.notes=false leaves them out; the default keeps them.
const markdown = '<!--\nSay this aloud.\n-->\n\n# Hello'

const render = (notes?: boolean) =>
  bespoke({
    renderer: (opts) => new Marp(opts).render(markdown),
    ...(notes === undefined ? {} : { notes }),
  })

describe('bespoke presenter notes (#701)', () => {
  it('includes the notes by default', async () => {
    const { result } = await render()

    expect(result).toContain('bespoke-marp-note')
    expect(result).toContain('Say this aloud.')
  })

  it('leaves the notes out when notes is false', async () => {
    const { result } = await render(false)

    expect(result).not.toContain('bespoke-marp-note')
    expect(result).not.toContain('Say this aloud.')
    expect(result).toContain('Hello')
  })
})
