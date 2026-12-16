export const ids = ['BV1Jgf6YvE8e', 'BV1rpWjevEip', 'BV1234567890']
export function sample(url) {
  const { origin, pathname, searchParams } = new URL(url)
  if (origin === 'https://www.reddit.com') return {
    data: { after: 't3_example', children: [{ kind: 't3', data: {
      title: 'Fixture', author: 'Alice', permalink: '/r/test/comments/example/',
    } }] },
  }
  const result = [{}, ...ids.map(bvid => ({ bvid, author: 'Sample', title: 'Python' }))]
  const bvid = searchParams.get('bvid')
  const data = pathname.endsWith('/nav') ? { wbi_img: { img_url: 'a', sub_url: 'b' } }
    : pathname.endsWith('/type') ? { result }
    : pathname.endsWith('/v2') ? { list: [{ bvid: ids[0], title: 'Sample', owner: { name: 'Alice' } }] }
    : { bvid, title: 'Python', owner: { name: bvid === ids[0] ? 'Alice' : 'Bob' },
        videos: 2, duration: 120, pages: [{ page: 2, part: 'P2', duration: 60, cid: 500001658674168 }] }
  return { code: 0, data }
}
