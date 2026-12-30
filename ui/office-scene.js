import * as THREE from './vendor/three.module.min.js'
import { departmentAccent, esc } from './office-views.js'

const BASE_FRUSTUM_H = 16.6
const POLICY_COLORS = {
  report_to_boss: 0xe8962e,
  auto_handoff: 0x18a96b,
  cc_and_handoff: 0x3b82f6
}
const POLICY_SHORT = {
  report_to_boss: '审批交接',
  auto_handoff: '自动直交',
  cc_and_handoff: '抄送直交'
}

function makeWoodTexture() {
  const c = document.createElement('canvas')
  c.width = 512
  c.height = 512
  const g = c.getContext('2d')
  if (!g) return null
  g.fillStyle = '#eddec8'
  g.fillRect(0, 0, 512, 512)
  const plankH = 32
  for (let i = 0; i < 16; i += 1) {
    const shade = (i % 3) * 3 - 3
    g.fillStyle = `rgb(${238 + shade}, ${222 + shade}, ${200 + shade})`
    g.fillRect(0, i * plankH, 512, plankH - 1.5)
    g.fillStyle = 'rgba(180,152,118,0.18)'
    g.fillRect(0, (i + 1) * plankH - 1.5, 512, 1.5)
    const jx = ((i * 173 + 60) % 420) + 40
    g.fillRect(jx, i * plankH, 1.5, plankH)
  }
  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.repeat.set(3.4, 2.8)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

function makeChartTexture(kind) {
  const c = document.createElement('canvas')
  c.width = 256
  c.height = 170
  const g = c.getContext('2d')
  if (!g) return null
  g.fillStyle = '#fcfaf6'
  g.fillRect(0, 0, 256, 170)
  g.strokeStyle = '#ebe3d7'
  g.lineWidth = 4
  g.strokeRect(4, 4, 248, 162)
  if (kind === 0) {
    const cols = ['#8cc0e8', '#f2a6b8', '#98d6b0', '#f7cb86']
    cols.forEach((col, i) => {
      g.fillStyle = col
      g.fillRect(28 + i * 50, 128 - (38 + i * 18), 32, 38 + i * 18)
    })
  } else if (kind === 1) {
    g.strokeStyle = '#8cc0e8'
    g.lineWidth = 4
    g.beginPath()
    g.moveTo(24, 126)
    g.lineTo(74, 86)
    g.lineTo(132, 96)
    g.lineTo(192, 48)
    g.lineTo(232, 56)
    g.stroke()
  } else {
    g.fillStyle = '#98d6b0'
    g.beginPath()
    g.arc(92, 88, 40, 0, Math.PI * 1.35)
    g.lineTo(92, 88)
    g.fill()
    g.fillStyle = '#f2a6b8'
    g.beginPath()
    g.arc(92, 88, 40, Math.PI * 1.35, Math.PI * 2)
    g.lineTo(92, 88)
    g.fill()
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

function getCubicleDimensions(capacity) {
  const cap = Math.max(1, Math.min(6, Number(capacity) || 2))
  if (cap === 1) return { w: 4.1, d: 4.3, cols: 1, rows: 1 }
  if (cap === 2) return { w: 6.4, d: 4.3, cols: 2, rows: 1 }
  if (cap <= 4) return { w: 6.8, d: 6.8, cols: 2, rows: 2 }
  return { w: 9.2, d: 6.8, cols: 3, rows: 2 }
}

function computeLayout(departments) {
  const ordered = [...departments].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  const cols = ordered.length <= 2 ? Math.max(1, ordered.length) : 3
  const gapX = 1.05
  const gapZ = 1.75

  // Group into rows so wide/tall cubicles dynamically expand their row without overlapping
  const rowItems = []
  for (let i = 0; i < ordered.length; i += cols) {
    rowItems.push(ordered.slice(i, i + cols))
  }

  let maxRowW = 0
  const rowMeta = rowItems.map((items) => {
    const dims = items.map((dept) => ({ dept, ...getCubicleDimensions(dept.capacity) }))
    const rowW = dims.reduce((acc, it) => acc + it.w, 0) + Math.max(0, dims.length - 1) * gapX
    const rowD = dims.reduce((acc, it) => Math.max(acc, it.d), 4.3)
    if (rowW > maxRowW) maxRowW = rowW
    return { dims, rowW, rowD }
  })

  const totalD =
    rowMeta.reduce((acc, r) => acc + r.rowD, 0) + Math.max(0, rowMeta.length - 1) * gapZ
  const roomW = Math.max(22.4, maxRowW + 4.2)
  const roomD = Math.max(17.4, totalD + 7.6)

  const cubicles = []
  let zCursor = -roomD / 2 + 1.55

  rowMeta.forEach((row) => {
    const cz = zCursor + row.rowD / 2
    let xCursor = -row.rowW / 2
    row.dims.forEach((item) => {
      const cx = xCursor + item.w / 2
      const cap = Math.max(1, Math.min(6, Number(item.dept.capacity) || 2))
      const seatSpacingX = item.cols === 3 ? 2.78 : 2.72
      const seatSpacingZ = 2.65
      const seats = Array.from({ length: cap }, (_, idx) => {
        const cIdx = idx % item.cols
        const rIdx = Math.floor(idx / item.cols)
        const countInThisRow =
          rIdx === item.rows - 1 && cap % item.cols !== 0 ? cap % item.cols : item.cols
        const x = cx + (cIdx - (countInThisRow - 1) / 2) * seatSpacingX
        const z =
          item.rows === 1
            ? cz + 0.1
            : cz + (rIdx - (item.rows - 1) / 2) * seatSpacingZ + 0.05
        return { x, z }
      })
      cubicles.push({
        dept: item.dept,
        capacity: cap,
        cx,
        cz,
        w: item.w,
        d: item.d,
        seats,
        // Place cubicle badge cleanly on the front-left glass rail so it never collides with head bubbles
        labelPos: new THREE.Vector3(cx, 0.28, cz + item.d / 2 + 0.14)
      })
      xCursor += item.w + gapX
    })
    zCursor += row.rowD + gapZ
  })

  return { roomW, roomD, totalD, rowCount: rowMeta.length, zFront: roomD / 2 - 2.35, cubicles }
}

function buildWorld(parent, metrics) {
  const textures = []
  const { roomW, roomD, zFront, cubicles } = metrics
  const woodTex = makeWoodTexture()
  if (woodTex) textures.push(woodTex)

  const floor = new THREE.Mesh(
    new THREE.BoxGeometry(roomW, 0.52, roomD),
    new THREE.MeshStandardMaterial({ map: woodTex ?? undefined, color: 0xf8f0e4, roughness: 0.86 })
  )
  floor.position.y = -0.26
  floor.receiveShadow = true
  parent.add(floor)

  const plinth = new THREE.Mesh(
    new THREE.BoxGeometry(roomW + 0.4, 0.34, roomD + 0.4),
    new THREE.MeshStandardMaterial({ color: 0xe2d2bc, roughness: 0.9 })
  )
  plinth.position.y = -0.58
  parent.add(plinth)

  const wallMat = new THREE.MeshStandardMaterial({ color: 0xfcf7ef, roughness: 0.92 })
  const wallH = 4.4
  const backWall = new THREE.Mesh(new THREE.BoxGeometry(roomW, wallH, 0.32), wallMat)
  backWall.position.set(0, wallH / 2, -roomD / 2 + 0.16)
  backWall.receiveShadow = true
  parent.add(backWall)

  const leftWall = new THREE.Mesh(new THREE.BoxGeometry(0.32, wallH, roomD), wallMat)
  leftWall.position.set(-roomW / 2 + 0.16, wallH / 2, 0)
  leftWall.receiveShadow = true
  parent.add(leftWall)

  const trimMat = new THREE.MeshStandardMaterial({ color: 0xf1bfa8, roughness: 0.78 })
  const trimB = new THREE.Mesh(new THREE.BoxGeometry(roomW - 0.3, 0.1, 0.08), trimMat)
  trimB.position.set(0, 1.88, -roomD / 2 + 0.34)
  parent.add(trimB)
  const trimL = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, roomD - 0.3), trimMat)
  trimL.position.set(-roomW / 2 + 0.34, 1.88, 0)
  parent.add(trimL)

  // Pastel charts on back wall
  ;[-6.2, 0, 6.2].forEach((bx, idx) => {
    const tex = makeChartTexture(idx)
    if (tex) textures.push(tex)
    const board = new THREE.Mesh(
      new THREE.PlaneGeometry(3.4, 2.05),
      new THREE.MeshBasicMaterial({ map: tex ?? undefined })
    )
    board.position.set(bx, 2.95, -roomD / 2 + 0.35)
    parent.add(board)
  })

  // Hanging wall clock on left wall
  const clkRim = new THREE.Mesh(
    new THREE.CylinderGeometry(0.52, 0.52, 0.1, 28),
    new THREE.MeshStandardMaterial({ color: 0xf0a98f, roughness: 0.6 })
  )
  clkRim.rotation.z = Math.PI / 2
  clkRim.position.set(-roomW / 2 + 0.35, 3.05, -2.5)
  parent.add(clkRim)
  const clkFace = new THREE.Mesh(
    new THREE.CylinderGeometry(0.42, 0.42, 0.12, 24),
    new THREE.MeshBasicMaterial({ color: 0xfffdf8 })
  )
  clkFace.rotation.z = Math.PI / 2
  clkFace.position.set(-roomW / 2 + 0.36, 3.05, -2.5)
  parent.add(clkFace)

  // Pastel bookshelf on left wall
  const shelf = new THREE.Group()
  shelf.position.set(-roomW / 2 + 0.42, 1.28, 1.6)
  parent.add(shelf)
  const shelfWood = new THREE.MeshStandardMaterial({ color: 0xe6caa2, roughness: 0.75 })
  ;[0, 0.76, 1.52].forEach((sy) => {
    const p = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.08, 3), shelfWood)
    p.position.y = sy
    shelf.add(p)
  })
  const bCols = [0xf5b8c8, 0xa8d8ea, 0xfae09e, 0xb8e0c2, 0xd4bcf2, 0xf7c59f]
  for (let row = 0; row < 2; row += 1) {
    for (let b = 0; b < 9; b += 1) {
      const bh = 0.44 + (b % 3) * 0.07
      const book = new THREE.Mesh(
        new THREE.BoxGeometry(0.34, bh, 0.22),
        new THREE.MeshStandardMaterial({ color: bCols[(b + row * 3) % bCols.length], roughness: 0.7 })
      )
      book.position.set(0.02, row * 0.76 + 0.04 + bh / 2, -1.2 + b * 0.3)
      shelf.add(book)
    }
  }

  // Foreground lounge
  const sofa = new THREE.Group()
  sofa.position.set(-roomW / 2 + 3.4, 0, zFront)
  sofa.rotation.y = 0.32
  parent.add(sofa)
  const sofaMat = new THREE.MeshStandardMaterial({ color: 0xa6d0e2, roughness: 0.82 })
  const sBase = new THREE.Mesh(new THREE.BoxGeometry(2.75, 0.56, 1.12), sofaMat)
  sBase.position.set(0, 0.34, 0)
  sBase.castShadow = true
  sofa.add(sBase)
  const sBack = new THREE.Mesh(new THREE.BoxGeometry(2.75, 0.86, 0.32), sofaMat)
  sBack.position.set(0, 0.84, -0.44)
  sBack.castShadow = true
  sofa.add(sBack)
  ;[-1.28, 1.28].forEach((ax) => {
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.7, 1.12), sofaMat)
    arm.position.set(ax, 0.56, 0)
    sofa.add(arm)
  })
  const p1 = new THREE.Mesh(
    new THREE.BoxGeometry(0.54, 0.5, 0.2),
    new THREE.MeshStandardMaterial({ color: 0xf7b983, roughness: 0.85 })
  )
  p1.position.set(-0.6, 0.82, -0.14)
  p1.rotation.z = 0.1
  sofa.add(p1)
  const p2 = new THREE.Mesh(
    new THREE.BoxGeometry(0.54, 0.5, 0.2),
    new THREE.MeshStandardMaterial({ color: 0xfce08b, roughness: 0.85 })
  )
  p2.position.set(0.6, 0.82, -0.14)
  p2.rotation.z = -0.1
  sofa.add(p2)

  const rug = new THREE.Mesh(
    new THREE.CylinderGeometry(2.5, 2.5, 0.04, 44),
    new THREE.MeshStandardMaterial({ color: 0xfefbf5, roughness: 0.94 })
  )
  rug.scale.set(1.55, 1, 0.72)
  rug.position.set(-0.2, 0.02, zFront + 0.12)
  rug.receiveShadow = true
  parent.add(rug)
  const rugRing = new THREE.Mesh(
    new THREE.TorusGeometry(2.3, 0.06, 10, 48),
    new THREE.MeshStandardMaterial({ color: 0xf3ba94, roughness: 0.85 })
  )
  rugRing.rotation.x = Math.PI / 2
  rugRing.scale.set(1.55, 0.72, 1)
  rugRing.position.set(-0.2, 0.045, zFront + 0.12)
  parent.add(rugRing)

  const lamp = new THREE.Group()
  lamp.position.set(roomW / 2 - 4.8, 0, zFront + 0.1)
  parent.add(lamp)
  const lampBase = new THREE.Mesh(
    new THREE.CylinderGeometry(0.36, 0.4, 0.08, 20),
    new THREE.MeshStandardMaterial({ color: 0xe6c89d, roughness: 0.7 })
  )
  lampBase.position.y = 0.04
  lamp.add(lampBase)
  const lampStem = new THREE.Mesh(
    new THREE.CylinderGeometry(0.05, 0.06, 2, 12),
    new THREE.MeshStandardMaterial({ color: 0x6b5643, roughness: 0.65 })
  )
  lampStem.position.y = 1.02
  lamp.add(lampStem)
  const lampShade = new THREE.Mesh(
    new THREE.CylinderGeometry(0.36, 0.56, 0.65, 22),
    new THREE.MeshStandardMaterial({ color: 0xfff8e7, emissive: 0xffe4b5, emissiveIntensity: 0.42 })
  )
  lampShade.position.y = 2.08
  lamp.add(lampShade)

  const addPlant = (px, pz, scale) => {
    const pg = new THREE.Group()
    pg.position.set(px, 0, pz)
    pg.scale.setScalar(scale)
    parent.add(pg)
    const pot = new THREE.Mesh(
      new THREE.CylinderGeometry(0.42, 0.34, 0.56, 16),
      new THREE.MeshStandardMaterial({ color: 0xefe3ce, roughness: 0.85 })
    )
    pot.position.y = 0.28
    pg.add(pot)
    const balls = [
      [0, 1.06, 0, 0.48, 0x8cc87c],
      [-0.36, 0.86, 0.18, 0.32, 0xa2d692],
      [0.34, 0.9, -0.1, 0.34, 0x7ab86c]
    ]
    balls.forEach(([x, y, z, r, col]) => {
      const m = new THREE.Mesh(
        new THREE.SphereGeometry(r, 16, 14),
        new THREE.MeshStandardMaterial({ color: col, roughness: 0.78 })
      )
      m.position.set(x, y, z)
      m.castShadow = true
      pg.add(m)
    })
  }
  addPlant(roomW / 2 - 2.3, zFront - 0.1, 1.15)
  addPlant(-roomW / 2 + 1.8, -roomD / 2 + 1.6, 0.88)

  // Low-height frosted glass cubicles sized dynamically to capacity (1~6 desks)
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.28,
    roughness: 0.14,
    depthWrite: false
  })
  const frameMat = new THREE.MeshStandardMaterial({ color: 0xd9c6aa, roughness: 0.62 })

  cubicles.forEach((cub) => {
    const { cx, cz, w, d, dept } = cub
    const rugPad = new THREE.Mesh(
      new THREE.BoxGeometry(w - 0.16, 0.024, d - 0.16),
      new THREE.MeshStandardMaterial({ color: new THREE.Color(dept.rugTint || '#f4efe6'), roughness: 0.95 })
    )
    rugPad.position.set(cx, 0.013, cz)
    rugPad.receiveShadow = true
    parent.add(rugPad)

    const pH = 1.16
    const pT = 0.05
    const addGlassWall = (wx, wz, len, alongZ) => {
      if (len <= 0.1) return
      const gW = alongZ ? pT : len
      const gD = alongZ ? len : pT
      const pane = new THREE.Mesh(new THREE.BoxGeometry(gW, pH, gD), glassMat)
      pane.position.set(wx, pH / 2 + 0.02, wz)
      parent.add(pane)
      const cap = new THREE.Mesh(
        new THREE.BoxGeometry(alongZ ? pT + 0.028 : len + 0.028, 0.045, alongZ ? len + 0.028 : pT + 0.028),
        frameMat
      )
      cap.position.set(wx, pH + 0.04, wz)
      parent.add(cap)
    }
    const frontWing = Math.max(0.55, Math.min(1.5, w * 0.22))
    addGlassWall(cx, cz - d / 2, w, false)
    addGlassWall(cx - w / 2, cz, d, true)
    addGlassWall(cx + w / 2, cz, d, true)
    addGlassWall(cx - w / 2 + frontWing / 2, cz + d / 2, frontWing, false)
    addGlassWall(cx + w / 2 - frontWing / 2, cz + d / 2, frontWing, false)

    const strip = new THREE.Mesh(
      new THREE.BoxGeometry(Math.min(1.8, w * 0.38), 0.07, 0.085),
      new THREE.MeshStandardMaterial({ color: new THREE.Color(departmentAccent(dept.accent)), roughness: 0.5 })
    )
    strip.position.set(cx, pH + 0.068, cz - d / 2)
    parent.add(strip)
  })

  return { textures }
}

function buildEmployeeSeat(opts) {
  const { parent, liveSeat, x, z, selected, clickTargets, animatedRigs, bubbleAnchors } = opts
  const { seat, liveStatus } = liveSeat
  const { look } = seat
  const g = new THREE.Group()
  g.position.set(x, 0, z)
  parent.add(g)

  // Living floor halo ring: gold when selected, emerald pulse when replied, soft green when working
  let statusRing = null
  if (selected || liveStatus === 'replied' || liveStatus === 'working' || liveStatus === 'approval') {
    const ringCol = selected
      ? 0x2c231c
      : liveStatus === 'replied'
        ? 0x229662
        : liveStatus === 'approval'
          ? 0xd98824
          : 0x38bdf8
    statusRing = new THREE.Mesh(
      new THREE.TorusGeometry(1.06, selected ? 0.055 : 0.042, 10, 34),
      new THREE.MeshBasicMaterial({
        color: ringCol,
        transparent: true,
        opacity: selected ? 0.85 : 0.6
      })
    )
    statusRing.rotation.x = Math.PI / 2
    statusRing.position.y = 0.04
    g.add(statusRing)
  }

  const hit = new THREE.Mesh(
    new THREE.CylinderGeometry(1.08, 1.08, 2.2, 14),
    new THREE.MeshBasicMaterial({ visible: false })
  )
  hit.position.y = 1.1
  hit.userData = { kind: 'emp', seatId: seat.id }
  g.add(hit)
  clickTargets.push(hit)

  // Warm oak desk
  const deskMat = new THREE.MeshStandardMaterial({ color: 0xe6c89d, roughness: 0.68 })
  const top = new THREE.Mesh(new THREE.BoxGeometry(1.92, 0.095, 0.88), deskMat)
  top.position.set(0, 0.78, 0.38)
  top.castShadow = true
  top.receiveShadow = true
  g.add(top)
  ;[
    [-0.84, 0.04],
    [0.84, 0.04],
    [-0.84, 0.72],
    [0.84, 0.72]
  ].forEach(([lx, lz]) => {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.76, 10), deskMat)
    leg.position.set(lx, 0.38, lz)
    g.add(leg)
  })

  // Monitor + living screen glow + tiny desk status orb
  const monBody = new THREE.Mesh(
    new THREE.BoxGeometry(0.9, 0.58, 0.06),
    new THREE.MeshStandardMaterial({ color: 0x3a3735, roughness: 0.45 })
  )
  monBody.position.set(0, 1.22, 0.52)
  monBody.castShadow = true
  g.add(monBody)

  const screenMat = new THREE.MeshStandardMaterial({
    color: liveStatus === 'working' ? 0xdbeafe : liveStatus === 'replied' ? 0xd1fae5 : 0x52525b,
    emissive: liveStatus === 'working' ? 0x60a5fa : liveStatus === 'replied' ? 0x34d399 : 0x18181b,
    emissiveIntensity: liveStatus === 'working' ? 0.85 : liveStatus === 'replied' ? 0.55 : 0.12,
    roughness: 0.25
  })
  const monScreen = new THREE.Mesh(new THREE.PlaneGeometry(0.82, 0.5), screenMat)
  monScreen.position.set(0, 1.22, 0.485)
  monScreen.rotation.y = Math.PI
  g.add(monScreen)

  const monStand = new THREE.Mesh(
    new THREE.BoxGeometry(0.11, 0.22, 0.08),
    new THREE.MeshStandardMaterial({ color: 0x4b4642, roughness: 0.5 })
  )
  monStand.position.set(0, 0.94, 0.54)
  g.add(monStand)

  const orbMat = new THREE.MeshStandardMaterial({
    color: liveStatus === 'working' ? 0x38bdf8 : liveStatus === 'replied' ? 0x22c55e : liveStatus === 'approval' ? 0xf59e0b : 0xe7dcc8,
    emissive: liveStatus === 'working' ? 0x38bdf8 : liveStatus === 'replied' ? 0x22c55e : liveStatus === 'approval' ? 0xf59e0b : 0x000000,
    emissiveIntensity: liveStatus === 'idle' ? 0 : 0.7
  })
  const deskOrb = new THREE.Mesh(new THREE.SphereGeometry(0.07, 12, 10), orbMat)
  deskOrb.position.set(0.7, 0.88, 0.34)
  g.add(deskOrb)

  // Pastel chair
  const chairMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(look.chairColor || '#74a8dc'),
    roughness: 0.72
  })
  const cSeat = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.12, 18), chairMat)
  cSeat.position.set(0, 0.5, -0.42)
  g.add(cSeat)
  const cBack = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 0.24, 8, 16), chairMat)
  cBack.scale.set(1.15, 1, 0.38)
  cBack.position.set(0, 0.9, -0.72)
  g.add(cBack)

  // Chibi clay character
  const charRoot = new THREE.Group()
  charRoot.position.set(0, 0.54, -0.38)
  g.add(charRoot)
  const outfitMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(look.outfitColor || '#7cb5ec'),
    roughness: 0.68
  })
  const skinMat = new THREE.MeshStandardMaterial({ color: 0xfde2cc, roughness: 0.65 })
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.28, 0.24, 10, 18), outfitMat)
  body.position.y = 0.31
  body.castShadow = true
  charRoot.add(body)

  const headGroup = new THREE.Group()
  headGroup.position.set(0, 0.99, 0.02)
  charRoot.add(headGroup)
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.4, 22, 18), skinMat)
  head.scale.set(1.06, 0.96, 1)
  head.castShadow = true
  headGroup.add(head)

  const eyeMat = new THREE.MeshStandardMaterial({ color: 0x26211e, roughness: 0.15 })
  const glintMat = new THREE.MeshBasicMaterial({ color: 0xffffff })
  ;[-0.14, 0.14].forEach((ex) => {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.048, 10, 10), eyeMat)
    eye.position.set(ex, -0.02, 0.36)
    headGroup.add(eye)
    const glint = new THREE.Mesh(new THREE.SphereGeometry(0.016, 8, 8), glintMat)
    glint.position.set(ex - 0.016, 0, 0.405)
    headGroup.add(glint)
  })
  const blushMat = new THREE.MeshStandardMaterial({
    color: 0xf7a1a8,
    transparent: true,
    opacity: 0.55
  })
  ;[-0.23, 0.23].forEach((bx) => {
    const blush = new THREE.Mesh(new THREE.SphereGeometry(0.052, 10, 8), blushMat)
    blush.scale.set(1.25, 0.68, 0.35)
    blush.position.set(bx, -0.095, 0.34)
    headGroup.add(blush)
  })

  const hairMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(look.hairColor || '#2e2c2f'),
    roughness: 0.62
  })
  const hairCap = new THREE.Mesh(
    new THREE.SphereGeometry(0.43, 20, 16, 0, Math.PI * 2, 0, Math.PI * 0.56),
    hairMat
  )
  hairCap.position.set(0, 0.04, -0.02)
  hairCap.rotation.x = -0.16
  headGroup.add(hairCap)

  if (look.hairStyle === 'bun') {
    const bun = new THREE.Mesh(new THREE.SphereGeometry(0.18, 14, 12), hairMat)
    bun.position.set(0, 0.48, -0.04)
    headGroup.add(bun)
  } else if (look.hairStyle === 'bob') {
    ;[-0.34, 0.34].forEach((sx) => {
      const side = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.22, 8, 10), hairMat)
      side.position.set(sx, -0.08, -0.04)
      headGroup.add(side)
    })
  } else if (look.hairStyle === 'ponytail') {
    const tail = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.24, 8, 10), hairMat)
    tail.position.set(0.24, 0.02, -0.34)
    tail.rotation.set(0.35, 0, 0.35)
    headGroup.add(tail)
  } else if (look.hairStyle === 'spiky') {
    ;[-0.12, 0, 0.12].forEach((tx, idx) => {
      const tuft = new THREE.Mesh(new THREE.ConeGeometry(0.095, 0.22, 8), hairMat)
      tuft.position.set(tx, 0.45, 0.03 - idx * 0.02)
      tuft.rotation.z = (idx - 1) * -0.25
      headGroup.add(tuft)
    })
  }

  if (look.accessory === 'glasses') {
    const glM = new THREE.MeshStandardMaterial({ color: 0x3b3530, roughness: 0.4 })
    ;[-0.14, 0.14].forEach((gx) => {
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.085, 0.014, 8, 16), glM)
      rim.position.set(gx, -0.02, 0.39)
      headGroup.add(rim)
    })
  } else if (look.accessory === 'beret') {
    const beret = new THREE.Mesh(
      new THREE.SphereGeometry(0.32, 16, 12),
      new THREE.MeshStandardMaterial({ color: 0xe38db0, roughness: 0.78 })
    )
    beret.scale.set(1.2, 0.34, 1.1)
    beret.position.set(-0.08, 0.41, -0.02)
    beret.rotation.z = 0.2
    headGroup.add(beret)
  } else if (look.accessory === 'headphones') {
    const band = new THREE.Mesh(
      new THREE.TorusGeometry(0.45, 0.038, 8, 20, Math.PI),
      new THREE.MeshStandardMaterial({ color: 0x3d4759, roughness: 0.5 })
    )
    band.position.y = 0.04
    headGroup.add(band)
  } else if (look.accessory === 'mic') {
    const mic = new THREE.Mesh(
      new THREE.SphereGeometry(0.05, 10, 10),
      new THREE.MeshStandardMaterial({ color: 0xe07b47, roughness: 0.5 })
    )
    mic.position.set(0.15, -0.13, 0.37)
    headGroup.add(mic)
  }

  const handL = new THREE.Mesh(new THREE.SphereGeometry(0.095, 10, 10), skinMat)
  handL.position.set(-0.22, 0.36, 0.42)
  charRoot.add(handL)
  const handR = new THREE.Mesh(new THREE.SphereGeometry(0.095, 10, 10), skinMat)
  handR.position.set(0.22, 0.36, 0.42)
  charRoot.add(handR)

  const phase = (seat.id.split('').reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % 628) / 100
  animatedRigs.push({
    seatId: seat.id,
    status: liveStatus,
    charRoot,
    headGroup,
    handL,
    handR,
    screenMat,
    orbMat,
    statusRing,
    phase
  })
  bubbleAnchors.push({ liveSeat, worldPos: new THREE.Vector3(x, 2.52, z - 0.35) })
}

function buildEmptySeat(opts) {
  const { parent, dept, seatIndex, x, z, clickTargets, emptyAnchors } = opts
  const g = new THREE.Group()
  g.position.set(x, 0, z)
  parent.add(g)

  // Real translucent oak desk + subtle stool so adding/removing desks visibly changes the room!
  const deskMat = new THREE.MeshStandardMaterial({
    color: 0xf1e3cc,
    transparent: true,
    opacity: 0.78,
    roughness: 0.75
  })
  const top = new THREE.Mesh(new THREE.BoxGeometry(1.82, 0.085, 0.84), deskMat)
  top.position.set(0, 0.76, 0.38)
  g.add(top)
  ;[
    [-0.78, 0.06],
    [0.78, 0.06],
    [-0.78, 0.7],
    [0.78, 0.7]
  ].forEach(([lx, lz]) => {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.74, 8), deskMat)
    leg.position.set(lx, 0.37, lz)
    g.add(leg)
  })
  const chair = new THREE.Mesh(
    new THREE.CylinderGeometry(0.32, 0.32, 0.1, 16),
    new THREE.MeshStandardMaterial({ color: 0xe8dfd1, transparent: true, opacity: 0.65 })
  )
  chair.position.set(0, 0.48, -0.36)
  g.add(chair)

  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(0.76, 0.032, 8, 28),
    new THREE.MeshStandardMaterial({
      color: new THREE.Color(departmentAccent(dept.accent)),
      transparent: true,
      opacity: 0.36
    })
  )
  ring.rotation.x = Math.PI / 2
  ring.position.y = 0.038
  g.add(ring)

  const hit = new THREE.Mesh(
    new THREE.CylinderGeometry(0.95, 0.95, 1.4, 12),
    new THREE.MeshBasicMaterial({ visible: false })
  )
  hit.position.y = 0.7
  hit.userData = { kind: 'empty', departmentId: dept.id, seatIndex }
  g.add(hit)
  clickTargets.push(hit)
  emptyAnchors.push({ dept, seatIndex, worldPos: new THREE.Vector3(x, 1.24, z + 0.15) })
}

function disposeGroup(group) {
  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.geometry.dispose()
      if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose())
      else obj.material.dispose()
    }
  })
  group.clear()
}

export class IsometricOfficeController {
  constructor(viewportEl, callbacks) {
    this.vp = viewportEl
    this.callbacks = callbacks
    this.canvas = viewportEl.querySelector('canvas')
    this.overlay = viewportEl.querySelector('.office-overlay')
    this.flowSvg = viewportEl.querySelector('.flow-svg')
    if (!this.flowSvg) {
      this.flowSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      this.flowSvg.setAttribute('class', 'flow-svg')
      this.vp.insertBefore(this.flowSvg, this.overlay.nextSibling)
    }
    this.frustumH = BASE_FRUSTUM_H
    this.camState = { theta: 0.46, targetTheta: 0.46, phi: 0.98, targetPhi: 0.98, zoom: 1, targetZoom: 1 }
    this.routeCurves = []
    this.flowPulses = []
    this.routeAnchors = []
    this.flight = null
    this.flightIdx = 0
    this.textures = []
    this.animatedRigs = []
    this.clickTargets = []
    this.bubbleAnchors = []
    this.emptyAnchors = []
    this.roomAnchors = []
    this.selectedSeatId = null
    this.lastSig = ''
    this.lastWorldSig = ''
    this.lastDynSig = ''
    this.disposed = false
    this._init()
  }

  _init() {
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.04

    this.scene = new THREE.Scene()
    this.camera = new THREE.OrthographicCamera(-10, 10, this.frustumH / 2, -this.frustumH / 2, -55, 110)
    this.lookAt = new THREE.Vector3(0, 1.25, -0.7)

    this.scene.add(new THREE.HemisphereLight(0xfffdf8, 0xe8d8c0, 1.54))
    const key = new THREE.DirectionalLight(0xfff7e8, 0.72)
    key.position.set(16, 26, 18)
    key.castShadow = true
    key.shadow.mapSize.set(2048, 2048)
    key.shadow.camera.left = -22
    key.shadow.camera.right = 22
    key.shadow.camera.top = 20
    key.shadow.camera.bottom = -20
    key.shadow.radius = 4.5
    key.shadow.bias = -0.0005
    this.scene.add(key)
    const fill = new THREE.DirectionalLight(0xf3f7ff, 0.36)
    fill.position.set(-14, 12, 8)
    this.scene.add(fill)

    this.worldGroup = new THREE.Group()
    this.dynGroup = new THREE.Group()
    this.scene.add(this.worldGroup, this.dynGroup)

    this.courierOrb = new THREE.Group()
    const orbCore = new THREE.Mesh(
      new THREE.SphereGeometry(0.24, 16, 14),
      new THREE.MeshStandardMaterial({ color: 0xf59e0b, emissive: 0xf59e0b, emissiveIntensity: 0.9 })
    )
    this.orbRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.36, 0.04, 10, 22),
      new THREE.MeshBasicMaterial({ color: 0xfef3c7 })
    )
    this.courierOrb.add(orbCore, this.orbRing)
    this.courierOrb.visible = false
    this.scene.add(this.courierOrb)

    this._resize = () => {
      const w = this.vp.clientWidth || 640
      const h = this.vp.clientHeight || 420
      const aspect = w / h
      this.camera.left = (-this.frustumH * aspect) / 2
      this.camera.right = (this.frustumH * aspect) / 2
      this.camera.top = this.frustumH / 2
      this.camera.bottom = -this.frustumH / 2
      this.camera.updateProjectionMatrix()
      this.renderer.setSize(w, h, false)
      this.lastSig = ''
    }
    this.resizeObserver = new ResizeObserver(this._resize)
    this.resizeObserver.observe(this.vp)
    this._resize()

    // Drag orbit & raycast click
    const raycaster = new THREE.Raycaster()
    const ptr = new THREE.Vector2()
    let dragging = false
    let moved = 0
    let lastX = 0
    let lastY = 0
    this.vp.addEventListener('pointerdown', (e) => {
      if (e.target instanceof HTMLElement && e.target.closest('[data-office-ui]')) return
      dragging = true
      moved = 0
      lastX = e.clientX
      lastY = e.clientY
      this.vp.setPointerCapture(e.pointerId)
    })
    this.vp.addEventListener('pointermove', (e) => {
      if (!dragging) return
      const dx = e.clientX - lastX
      const dy = e.clientY - lastY
      moved += Math.hypot(dx, dy)
      lastX = e.clientX
      lastY = e.clientY
      this.camState.targetTheta = Math.max(0.08, Math.min(1.36, this.camState.targetTheta - dx * 0.0065))
      this.camState.targetPhi = Math.max(0.62, Math.min(1.18, this.camState.targetPhi - dy * 0.005))
    })
    this.vp.addEventListener('pointerup', (e) => {
      if (!dragging) return
      dragging = false
      if (moved < 6) {
        const rect = this.canvas.getBoundingClientRect()
        ptr.x = ((e.clientX - rect.left) / rect.width) * 2 - 1
        ptr.y = -((e.clientY - rect.top) / rect.height) * 2 + 1
        raycaster.setFromCamera(ptr, this.camera)
        const hits = raycaster.intersectObjects(this.clickTargets, false)
        if (hits.length > 0) {
          const ud = hits[0].object.userData
          if (ud.kind === 'emp' && ud.seatId) {
            this.callbacks.onSelectSeat(ud.seatId, { openAnswerIfReady: true })
          } else if (ud.kind === 'empty' && ud.departmentId) {
            this.callbacks.onClickEmptySlot?.(ud.departmentId, ud.seatIndex, e.clientX - rect.left, e.clientY - rect.top)
          }
        }
      }
    })
    this.vp.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault()
        this.camState.targetZoom = Math.max(0.72, Math.min(1.8, this.camState.targetZoom - e.deltaY * 0.001))
      },
      { passive: false }
    )

    this.clock = new THREE.Clock()
    const projV = new THREE.Vector3()
    const tick = () => {
      if (this.disposed) return
      this.rafId = requestAnimationFrame(tick)
      const dt = Math.min(0.05, this.clock.getDelta())
      const t = this.clock.elapsedTime
      const cs = this.camState
      const k = Math.min(1, dt * 8.5)
      cs.theta += (cs.targetTheta - cs.theta) * k
      cs.phi += (cs.targetPhi - cs.phi) * k
      cs.zoom += (cs.targetZoom - cs.zoom) * k

      const dist = 30
      this.camera.position.set(
        this.lookAt.x + dist * Math.sin(cs.phi) * Math.sin(cs.theta),
        this.lookAt.y + dist * Math.cos(cs.phi),
        this.lookAt.z + dist * Math.sin(cs.phi) * Math.cos(cs.theta)
      )
      this.camera.zoom = cs.zoom
      this.camera.lookAt(this.lookAt)
      this.camera.updateProjectionMatrix()

      // Living employee & workstation animations
      for (const rig of this.animatedRigs) {
        const isWork = rig.status === 'working'
        const isReplied = rig.status === 'replied'
        rig.headGroup.position.y =
          0.99 + Math.sin(t * (isWork ? 3.8 : isReplied ? 3.2 : 1.9) + rig.phase) * (isWork ? 0.025 : isReplied ? 0.028 : 0.014)
        rig.headGroup.rotation.y =
          Math.sin(t * (isWork ? 1.5 : 0.65) + rig.phase) * (isWork ? 0.1 : isReplied ? 0.14 : 0.08)
        rig.headGroup.rotation.z = isReplied ? Math.sin(t * 2.8 + rig.phase) * 0.07 : 0
        const spd = isWork ? 15 : 2.1
        const amp = isWork ? 0.028 : 0.006
        rig.handL.position.y = 0.36 + Math.sin(t * spd + rig.phase) * amp
        rig.handR.position.y = 0.36 + Math.cos(t * spd + rig.phase) * amp
        if (isWork && rig.screenMat) {
          rig.screenMat.emissiveIntensity = 0.65 + Math.sin(t * 5.2 + rig.phase) * 0.25
        }
        if (rig.statusRing && (isReplied || isWork)) {
          const pulse = 1 + Math.sin(t * 3.4 + rig.phase) * 0.045
          rig.statusRing.scale.set(pulse, pulse, 1)
        }
      }

      // Living luminous SVG comet dots gliding smoothly along overhead highlight arcs
      if (this.flowComets && this.flowComets.length > 0) {
        for (const c of this.flowComets) {
          const u = (t * (c.isRelated ? 0.42 : 0.26) + c.offset) % 1
          const inv = 1 - u
          const px = inv * inv * c.x1 + 2 * inv * u * c.cx + u * u * c.x2
          const py = inv * inv * c.y1 + 2 * inv * u * c.cy + u * u * c.y2
          c.outer.setAttribute('cx', px.toFixed(1))
          c.outer.setAttribute('cy', py.toFixed(1))
          c.inner.setAttribute('cx', px.toFixed(1))
          c.inner.setAttribute('cy', py.toFixed(1))
        }
      }

      if (this.flight) {
        this.flight.t += dt * 0.85
        if (this.flight.t >= 1) {
          this.courierOrb.visible = false
          this.flight = null
        } else {
          this.courierOrb.visible = true
          this.courierOrb.position.copy(this.flight.curve.getPoint(this.flight.t))
          this.orbRing.rotation.y += dt * 4.5
          this.orbRing.rotation.x += dt * 2.8
        }
      }

      this.renderer.render(this.scene, this.camera)
      this._syncOverlay(projV)
    }
    tick()
  }

  update(departments, liveSeats, selectedSeatId, activeHandoffs = []) {
    this.selectedSeatId = selectedSeatId
    const handoffs = Array.isArray(activeHandoffs) ? activeHandoffs : []

    const worldSig = JSON.stringify(
      departments.map((d) => [d.id, d.name, d.accent, d.rugTint, d.order, d.capacity ?? 2])
    )
    const dynSig = JSON.stringify([
      worldSig,
      selectedSeatId,
      handoffs.map((h) => [h.fromSeatId, h.toSeatId, h.policy || '']),
      liveSeats.map((ls) => [
        ls.seat.id,
        ls.seat.departmentId,
        ls.seat.seatIndex,
        ls.seat.look.outfitColor,
        ls.seat.look.chairColor,
        ls.seat.look.hairStyle,
        ls.seat.look.accessory,
        ls.liveStatus
      ])
    ])

    // Fast path: if rooms, seats, looks, routes & status colors didn't change, update bubble texts in-place (zero 3D flicker!)
    if (worldSig === this.lastWorldSig && dynSig === this.lastDynSig) {
      const byId = new Map(liveSeats.map((ls) => [ls.seat.id, ls]))
      for (const anchor of this.bubbleAnchors) {
        const fresh = byId.get(anchor.liveSeat.seat.id)
        if (fresh) anchor.liveSeat = fresh
      }
      this.lastSig = ''
      return
    }

    const metrics = computeLayout(departments)
    if (worldSig !== this.lastWorldSig) {
      disposeGroup(this.worldGroup)
      this.textures.forEach((t) => t.dispose())
      this.textures = []
      const span = Math.max(metrics.roomW * 0.68, metrics.roomD * 0.94)
      this.frustumH = Math.max(BASE_FRUSTUM_H + 1.5, span * 0.98 + 1.2)
      this.lookAt.set(0, 1.55 + Math.max(0, metrics.rowCount - 2) * 0.22, -0.55)
      this._resize()
      const built = buildWorld(this.worldGroup, metrics)
      this.textures = built.textures
      this.lastWorldSig = worldSig
    }

    disposeGroup(this.dynGroup)
    this.lastDynSig = dynSig

    this.animatedRigs = []
    this.clickTargets = []
    this.bubbleAnchors = []
    this.emptyAnchors = []
    this.roomAnchors = []
    this.routeCurves = []
    this.flowPulses = []
    this.routeAnchors = []

    const seatPosById = new Map()
    metrics.cubicles.forEach((cub) => {
      let occupied = 0
      cub.seats.forEach((pos, idx) => {
        const match = liveSeats.find(
          (ls) => ls.seat.departmentId === cub.dept.id && ls.seat.seatIndex === idx
        )
        if (match) {
          occupied += 1
          seatPosById.set(match.seat.id, {
            x: pos.x,
            z: pos.z,
            cz: cub.cz,
            deptId: cub.dept.id,
            name: match.seat.name
          })
          buildEmployeeSeat({
            parent: this.dynGroup,
            liveSeat: match,
            x: pos.x,
            z: pos.z,
            selected: match.seat.id === selectedSeatId,
            clickTargets: this.clickTargets,
            animatedRigs: this.animatedRigs,
            bubbleAnchors: this.bubbleAnchors
          })
        } else {
          buildEmptySeat({
            parent: this.dynGroup,
            dept: cub.dept,
            seatIndex: idx,
            x: pos.x,
            z: pos.z,
            clickTargets: this.clickTargets,
            emptyAnchors: this.emptyAnchors
          })
        }
      })
      this.roomAnchors.push({ dept: cub.dept, capacity: cub.capacity, occupied, worldPos: cub.labelPos })
    })

    // Overhead luminous workflow arcs: ONLY display active live handoffs (never cluttered static lines!)
    for (const ho of handoffs) {
      const a = seatPosById.get(ho.fromSeatId)
      const b = seatPosById.get(ho.toSeatId)
      if (!a || !b) continue

      const p1 = new THREE.Vector3(a.x, 2.52, a.z - 0.35)
      const p2 = new THREE.Vector3(b.x, 2.52, b.z - 0.35)
      const dist = p1.distanceTo(p2)
      const mid = p1.clone().add(p2).multiplyScalar(0.5)
      mid.y = Math.min(5.2, 4.1 + dist * 0.12)
      const curve = new THREE.QuadraticBezierCurve3(p1, mid, p2)
      const col = POLICY_COLORS[ho.policy] ?? 0x18a96b

      this.routeCurves.push(curve)
      this.routeAnchors.push({
        fromId: ho.fromSeatId,
        toId: ho.toSeatId,
        fromName: a.name,
        toName: b.name,
        policy: ho.policy || 'auto_handoff',
        colorHex: '#' + col.toString(16).padStart(6, '0'),
        isOutgoingSelected: true,
        isRelated: true,
        fromWorld: p1,
        toWorld: p2
      })
    }
    this.lastSig = ''
  }

  _syncOverlay(projV) {
    if (!this.overlay) return
    const w = this.vp.clientWidth || 640
    const h = this.vp.clientHeight || 420
    const toScreen = (wp) => {
      projV.copy(wp).project(this.camera)
      return {
        left: Math.round((projV.x * 0.5 + 0.5) * w),
        top: Math.round((-projV.y * 0.5 + 0.5) * h)
      }
    }
    const rooms = this.roomAnchors.map((r) => ({ ...r, ...toScreen(r.worldPos) }))
    const bubbles = this.bubbleAnchors.map((b) => ({ ...b, ...toScreen(b.worldPos) }))
    const empties = this.emptyAnchors.map((e) => ({ ...e, ...toScreen(e.worldPos) }))
    const compact = w < 460
    const bubbleTopOffset = compact ? 34 : 44
    const routes = this.routeAnchors.map((rt) => {
      const p1 = toScreen(rt.fromWorld)
      const p2 = toScreen(rt.toWorld)
      const x1 = p1.left
      const y1 = p1.top - bubbleTopOffset
      const x2 = p2.left
      const y2 = p2.top - bubbleTopOffset
      const dist2d = Math.hypot(x2 - x1, y2 - y1)
      const lift = Math.max(compact ? 34 : 48, Math.min(compact ? 72 : 108, dist2d * 0.36))
      const cx = (x1 + x2) / 2
      const cy = Math.min(y1, y2) - lift
      // Peak of quadratic Bézier at t = 0.5
      const peakX = Math.round(0.25 * x1 + 0.5 * cx + 0.25 * x2)
      const peakY = Math.round(0.25 * y1 + 0.5 * cy + 0.25 * y2)
      return { ...rt, x1, y1, x2, y2, cx, cy, peakX, peakY }
    })
    const sig = JSON.stringify([
      w,
      h,
      rooms.map((r) => [r.dept.id, r.dept.name, r.dept.accent, r.occupied, r.capacity, r.left, r.top]),
      bubbles.map((b) => [
        b.liveSeat.seat.id,
        b.liveSeat.seat.name,
        b.liveSeat.liveStatus,
        b.liveSeat.liveBubbleText,
        b.left,
        b.top
      ]),
      empties.map((e) => [e.dept.id, e.seatIndex, e.left, e.top]),
      routes.map((rt) => [rt.fromId, rt.toId, rt.fromName, rt.toName, rt.policy, rt.isRelated, rt.x1, rt.y1, rt.x2, rt.y2]),
      this.selectedSeatId
    ])
    if (sig === this.lastSig) return
    this.lastSig = sig

    this.overlay.innerHTML = ''
    this._renderOverheadFlowSvg(w, h, routes, compact)

    // Floating spotlight route label ONLY at the top apex of the selected employee's outgoing arc
    if (!compact) {
      for (const rt of routes) {
        if (!rt.isOutgoingSelected) continue
        const badge = document.createElement('button')
        badge.type = 'button'
        badge.setAttribute('data-office-ui', '1')
        badge.className = 'route-pill active'
        badge.style.left = `${rt.peakX}px`
        badge.style.top = `${Math.max(14, rt.peakY - 24)}px`
        badge.style.setProperty('--route-col', rt.colorHex)
        badge.title = `${rt.fromName} → ${rt.toName}（${POLICY_SHORT[rt.policy] || '交接'}）`
        badge.innerHTML = `<span>${esc(rt.fromName)}</span><span class="route-arrow">➜</span><span>${esc(rt.toName)}</span>`
        badge.onclick = (ev) => {
          ev.stopPropagation()
          this.triggerHandoffDemo()
        }
        this.overlay.appendChild(badge)
      }
    }

    // Clickable department name pills (no bulky numbers unless space allows)
    for (const r of rooms) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.setAttribute('data-office-ui', '1')
      btn.className = 'room-tag'
      btn.style.left = `${r.left}px`
      btn.style.top = `${r.top}px`
      btn.title = `${r.dept.name}（${r.occupied}/${r.capacity} 工位 · 点击管理）`
      btn.innerHTML = `<span class="room-dot" style="background:${departmentAccent(r.dept.accent)}"></span><span>${esc(r.dept.name)}</span><span class="room-cap">${esc(r.occupied)}/${esc(r.capacity)}</span>`
      btn.onclick = (ev) => {
        ev.stopPropagation()
        this.callbacks.onClickDepartment?.(r.dept.id)
      }
      this.overlay.appendChild(btn)
    }

    // Minimalist employee bubbles (ZERO model names!)
    for (const b of bubbles) {
      const ls = b.liveSeat
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.setAttribute('data-office-ui', '1')
      const isSel = ls.seat.id === this.selectedSeatId
      const stateCls =
        ls.liveStatus === 'replied'
          ? ' replied'
          : ls.liveStatus === 'working'
            ? ' working'
            : ls.liveStatus === 'approval'
              ? ' approval'
              : ''
      btn.className = `emp-bubble${isSel ? ' selected' : ''}${stateCls}`
      btn.style.left = `${b.left}px`
      btn.style.top = `${b.top}px`
      const dot =
        ls.liveStatus === 'replied'
          ? '#229662'
          : ls.liveStatus === 'working'
            ? '#0ea5e9'
            : ls.liveStatus === 'approval'
              ? '#d98824'
              : ls.liveStatus === 'meta'
                ? '#34d399'
                : '#b5a898'
      const indicator =
        ls.liveStatus === 'working'
          ? '<span class="spin-ring" style="width:9px;height:9px;border-width:1.6px;"></span>'
          : `<span class="status-dot" style="background:${dot}"></span>`
      btn.innerHTML = `<div class="emp-bubble-name">${indicator}<span class="truncate">${esc(ls.seat.name)}</span></div><div class="emp-bubble-text">${esc(ls.liveBubbleText)}</div>`
      btn.onclick = (ev) => {
        ev.stopPropagation()
        this.callbacks.onSelectSeat(ls.seat.id, { openAnswerIfReady: true })
      }
      this.overlay.appendChild(btn)
    }

    // Clickable empty desk slots (in hall AND sidebar) -> opens Living Empty Desk Micro-Menu!
    if (!compact) {
      for (const e of empties) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.setAttribute('data-office-ui', '1')
        btn.className = 'empty-pill'
        btn.style.left = `${e.left}px`
        btn.style.top = `${e.top}px`
        btn.textContent = '＋'
        btn.title = `空工位 · 点击招人 / 调人 / 删工位`
        btn.onclick = (ev) => {
          ev.stopPropagation()
          this.callbacks.onClickEmptySlot?.(e.dept.id, e.seatIndex, e.left, e.top)
        }
        this.overlay.appendChild(btn)
      }
    }
  }

  _renderOverheadFlowSvg(w, h, routes, compact) {
    if (!this.flowSvg) return
    const NS = 'http://www.w3.org/2000/svg'
    this.flowSvg.setAttribute('viewBox', `0 0 ${w} ${h}`)
    this.flowSvg.setAttribute('width', String(w))
    this.flowSvg.setAttribute('height', String(h))
    this.flowSvg.innerHTML = ''
    this.flowComets = []
    if (!routes || routes.length === 0) return

    const defs = document.createElementNS(NS, 'defs')
    // Soft luminous bloom filter for high-gloss overhead highlight beams
    defs.innerHTML = `
      <filter id="studio-arc-glow" x="-30%" y="-30%" width="160%" height="160%">
        <feGaussianBlur stdDeviation="3.6" result="blur" />
        <feMerge>
          <feMergeNode in="blur" />
          <feMergeNode in="SourceGraphic" />
        </feMerge>
      </filter>
    `
    this.flowSvg.appendChild(defs)

    const mk = (tag, attrs) => {
      const el = document.createElementNS(NS, tag)
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v))
      return el
    }

    // Draw non-selected routes first, then highlighted/selected routes on top!
    const sorted = [...routes].sort((a, b) => Number(a.isRelated) - Number(b.isRelated))
    for (const rt of sorted) {
      const { x1, y1, cx, cy, x2, y2, colorHex, isRelated } = rt
      const d = `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`
      const g = mk('g', { opacity: isRelated ? '1' : '0.72' })

      // 1. Wide luminous outer bloom glow
      g.appendChild(
        mk('path', {
          d,
          fill: 'none',
          stroke: colorHex,
          'stroke-width': isRelated ? (compact ? '6.5' : '9') : (compact ? '4.5' : '6'),
          'stroke-linecap': 'round',
          opacity: isRelated ? '0.32' : '0.18',
          filter: 'url(#studio-arc-glow)'
        })
      )

      // 2. Crisp vibrant colored overhead beam
      g.appendChild(
        mk('path', {
          d,
          fill: 'none',
          stroke: colorHex,
          'stroke-width': isRelated ? (compact ? '2.8' : '3.6') : (compact ? '2' : '2.5'),
          'stroke-linecap': 'round'
        })
      )

      // 3. Bright white specular highlight filament running through center!
      g.appendChild(
        mk('path', {
          d,
          fill: 'none',
          stroke: '#ffffff',
          'stroke-width': isRelated ? '1.3' : '0.9',
          'stroke-linecap': 'round',
          opacity: isRelated ? '0.92' : '0.68'
        })
      )

      // 4. Overhead glowing anchor dots on start & end heads
      g.appendChild(mk('circle', { cx: x1, cy: y1, r: isRelated ? '4.2' : '3.2', fill: colorHex, opacity: '0.45' }))
      g.appendChild(mk('circle', { cx: x1, cy: y1, r: isRelated ? '2.4' : '1.8', fill: '#ffffff', stroke: colorHex, 'stroke-width': '1.2' }))

      // 5. Crisp glowing directional arrowheads along the overhead arc (midpoint + landing tip!)
      const drawArrowAt = (u, size) => {
        const inv = 1 - u
        const px = inv * inv * x1 + 2 * inv * u * cx + u * u * x2
        const py = inv * inv * y1 + 2 * inv * u * cy + u * u * y2
        const tx = 2 * inv * (cx - x1) + 2 * u * (x2 - cx)
        const ty = 2 * inv * (cy - y1) + 2 * u * (y2 - cy)
        const ang = (Math.atan2(ty, tx) * 180) / Math.PI
        const arrowPath = `M ${size} 0 L ${-size * 0.72} ${-size * 0.62} L ${-size * 0.32} 0 L ${-size * 0.72} ${size * 0.62} Z`
        g.appendChild(
          mk('path', {
            d: arrowPath,
            fill: colorHex,
            stroke: '#ffffff',
            'stroke-width': '1.1',
            'stroke-linejoin': 'round',
            transform: `translate(${px.toFixed(1)} ${py.toFixed(1)}) rotate(${ang.toFixed(1)})`,
            filter: isRelated ? 'url(#studio-arc-glow)' : ''
          })
        )
      }
      drawArrowAt(0.5, isRelated ? (compact ? 6.5 : 8.5) : (compact ? 5.2 : 6.8))
      drawArrowAt(0.94, isRelated ? (compact ? 7 : 9.2) : (compact ? 5.8 : 7.4))

      // 6. Animated glowing comet beads gliding smoothly from upstream -> downstream
      const offsets = isRelated ? [0, 0.5] : [0.25]
      for (const offset of offsets) {
        const outer = mk('circle', {
          cx: x1,
          cy: y1,
          r: isRelated ? '6.2' : '4.4',
          fill: colorHex,
          opacity: isRelated ? '0.52' : '0.32',
          filter: 'url(#studio-arc-glow)'
        })
        const inner = mk('circle', {
          cx: x1,
          cy: y1,
          r: isRelated ? '2.7' : '2',
          fill: '#ffffff'
        })
        g.appendChild(outer)
        g.appendChild(inner)
        this.flowComets.push({ outer, inner, x1, y1, cx, cy, x2, y2, offset, isRelated })
      }

      this.flowSvg.appendChild(g)
    }
  }

  rotate(delta) {
    this.camState.targetTheta = Math.max(0.08, Math.min(1.36, this.camState.targetTheta + delta))
  }

  zoom(delta) {
    this.camState.targetZoom = Math.max(0.72, Math.min(1.8, this.camState.targetZoom + delta))
  }

  triggerHandoffDemo() {
    if (this.routeCurves.length === 0) return
    const curve = this.routeCurves[this.flightIdx % this.routeCurves.length]
    this.flightIdx += 1
    this.flight = { curve, t: 0 }
  }

  dispose() {
    this.disposed = true
    cancelAnimationFrame(this.rafId)
    this.resizeObserver.disconnect()
    disposeGroup(this.worldGroup)
    disposeGroup(this.dynGroup)
    this.textures.forEach((t) => t.dispose())
    this.renderer.dispose()
  }
}
