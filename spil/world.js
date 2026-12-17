window.SlowWorld = (function () {
  const BIOMES = {
    summer: {
      skyTop: 0x2e6eb5,
      skyHorizon: 0xcbe5f6,
      fog: 0xc5e0f2,
      fogDensity: 0.0042,
      groundBase: '#5d8b46',
      groundAccent: 'rgba(130, 175, 88, 0.25)',
      treeLeaf: [0x2d6a34, 0x3b843d, 0x4f9a44],
      sunColor: 0xfff5d8,
      sunIntensity: 2.1,
      ambientColor: 0x9ec5e6
    },
    autumn: {
      skyTop: 0x4d6b8e,
      skyHorizon: 0xefd1b1,
      fog: 0xe6c9ad,
      fogDensity: 0.0046,
      groundBase: '#8a7a42',
      groundAccent: 'rgba(190, 118, 56, 0.28)',
      treeLeaf: [0xc45824, 0xd88c27, 0x9a3d1f],
      sunColor: 0xffd2a6,
      sunIntensity: 1.9,
      ambientColor: 0xbcb0c8
    },
    coast: {
      skyTop: 0x354d8c,
      skyHorizon: 0xf7a87c,
      fog: 0xeba07d,
      fogDensity: 0.0038,
      groundBase: '#728c55',
      groundAccent: 'rgba(218, 198, 140, 0.25)',
      treeLeaf: [0x3b6f47, 0x4d8254, 0x629659],
      sunColor: 0xffb380,
      sunIntensity: 2.2,
      ambientColor: 0xd9a8b8
    },
    alpine: {
      skyTop: 0x3d73b8,
      skyHorizon: 0xddebf7,
      fog: 0xd7e6f5,
      fogDensity: 0.004,
      groundBase: '#c6d2dc',
      groundAccent: 'rgba(255, 255, 255, 0.35)',
      treeLeaf: [0x2f5349, 0x3c6659, 0x8ea7a1],
      sunColor: 0xffffff,
      sunIntensity: 2.0,
      ambientColor: 0xb8d4f0
    }
  };

  function getRoadX(z) {
    return (
      Math.sin(z * 0.0075) * 42 +
      Math.sin(z * 0.0029 + 1.4) * 28
    );
  }

  function getRoadSlopeX(z) {
    return (
      Math.cos(z * 0.0075) * 42 * 0.0075 +
      Math.cos(z * 0.0029 + 1.4) * 28 * 0.0029
    );
  }

  function getRoadY(z) {
    return (
      Math.sin(z * 0.009) * 6.5 +
      Math.cos(z * 0.0035 + 0.7) * 5.0
    );
  }

  function getTerrainY(x, z) {
    const rx = getRoadX(z);
    const ry = getRoadY(z);
    const dist = Math.abs(x - rx);
    if (dist < 6.8) return ry;
    const blend = Math.min(1, (dist - 6.8) / 14);
    const smooth = blend * blend * (3 - 2 * blend);
    const hills =
      Math.sin(x * 0.028 + z * 0.021) * 9.5 +
      Math.cos(x * 0.015 - z * 0.019) * 14.0 +
      Math.sin(dist * 0.03) * 4.5;
    return ry + hills * smooth;
  }

  function createWorld(scene) {
    const group = new THREE.Group();
    scene.add(group);

    const asphaltTex = window.SlowTextures.createAsphaltTexture();
    const roadMat = new THREE.MeshStandardMaterial({
      map: asphaltTex,
      roughness: 0.92,
      metalness: 0.05
    });

    let currentBiome = 'summer';
    let groundTex = window.SlowTextures.createGrassTexture(
      BIOMES.summer.groundBase,
      BIOMES.summer.groundAccent
    );
    const groundMat = new THREE.MeshStandardMaterial({
      map: groundTex,
      roughness: 0.98,
      metalness: 0.0
    });

    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5c4028, roughness: 0.95 });
    const rockMat = new THREE.MeshStandardMaterial({ color: 0x6f757c, roughness: 0.9 });

    const CHUNK_LEN = 40;
    const CHUNK_COUNT = 16;
    const ROAD_HALF = 5.4;
    const TERRAIN_HALF = 140;
    const chunks = [];

    function buildChunk(idx) {
      const cGroup = new THREE.Group();
      const zStart = idx * CHUNK_LEN;
      cGroup.userData.idx = idx;

      // Vej-segment
      const segs = 10;
      const roadGeo = new THREE.BufferGeometry();
      const rPos = [];
      const rUv = [];
      const rInd = [];
      for (let i = 0; i <= segs; i++) {
        const z = zStart + (i / segs) * CHUNK_LEN;
        const rx = getRoadX(z);
        const ry = getRoadY(z) + 0.04;
        rPos.push(rx - ROAD_HALF, ry, z, rx + ROAD_HALF, ry, z);
        const v = (i / segs) * 2;
        rUv.push(0, v, 1, v);
        if (i < segs) {
          const a = i * 2;
          rInd.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        }
      }
      roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
      roadGeo.setAttribute('uv', new THREE.Float32BufferAttribute(rUv, 2));
      roadGeo.setIndex(rInd);
      roadGeo.computeVertexNormals();
      const roadMesh = new THREE.Mesh(roadGeo, roadMat);
      roadMesh.receiveShadow = true;
      cGroup.add(roadMesh);

      // Terræn-segment
      const xSegs = 22;
      const zSegs = 6;
      const terrGeo = new THREE.BufferGeometry();
      const tPos = [];
      const tUv = [];
      const tInd = [];
      for (let iz = 0; iz <= zSegs; iz++) {
        const z = zStart + (iz / zSegs) * CHUNK_LEN;
        const rx = getRoadX(z);
        for (let ix = 0; ix <= xSegs; ix++) {
          const u = ix / xSegs;
          const x = rx + (u * 2 - 1) * TERRAIN_HALF;
          const y = getTerrainY(x, z);
          tPos.push(x, y, z);
          tUv.push(u * 8, (iz / zSegs) * 2);
        }
      }
      for (let iz = 0; iz < zSegs; iz++) {
        for (let ix = 0; ix < xSegs; ix++) {
          const a = iz * (xSegs + 1) + ix;
          const b = a + 1;
          const c = a + (xSegs + 1);
          const d = c + 1;
          tInd.push(a, c, b, b, c, d);
        }
      }
      terrGeo.setAttribute('position', new THREE.Float32BufferAttribute(tPos, 3));
      terrGeo.setAttribute('uv', new THREE.Float32BufferAttribute(tUv, 2));
      terrGeo.setIndex(tInd);
      terrGeo.computeVertexNormals();
      const terrMesh = new THREE.Mesh(terrGeo, groundMat);
      terrMesh.receiveShadow = true;
      cGroup.add(terrMesh);

      // Træer og sten langs vejen
      const biome = BIOMES[currentBiome];
      const count = 14;
      for (let p = 0; p < count; p++) {
        const z = zStart + Math.random() * CHUNK_LEN;
        const side = Math.random() < 0.5 ? -1 : 1;
        const offset = 10 + Math.random() * 88;
        const x = getRoadX(z) + side * offset;
        const y = getTerrainY(x, z);

        if (Math.random() < 0.8) {
          const tree = new THREE.Group();
          const h = 3.2 + Math.random() * 3.8;
          const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.42, h * 0.45, 7), trunkMat);
          trunk.position.y = h * 0.22;
          trunk.castShadow = true;
          tree.add(trunk);

          const leafColor = biome.treeLeaf[Math.floor(Math.random() * biome.treeLeaf.length)];
          const leafMat = new THREE.MeshStandardMaterial({ color: leafColor, roughness: 0.88 });
          const crown = new THREE.Mesh(new THREE.ConeGeometry(1.7 + Math.random() * 1.1, h * 0.9, 7), leafMat);
          crown.position.y = h * 0.72;
          crown.castShadow = true;
          crown.receiveShadow = true;
          tree.add(crown);

          tree.position.set(x, y, z);
          cGroup.add(tree);
        } else {
          const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(0.8 + Math.random() * 1.4, 0), rockMat);
          rock.position.set(x, y + 0.3, z);
          rock.rotation.set(Math.random(), Math.random(), Math.random());
          rock.castShadow = true;
          rock.receiveShadow = true;
          cGroup.add(rock);
        }
      }

      return cGroup;
    }

    function resetChunks(centerZ) {
      while (chunks.length) {
        group.remove(chunks.pop());
      }
      const startIdx = Math.floor(centerZ / CHUNK_LEN) - 2;
      for (let i = 0; i < CHUNK_COUNT; i++) {
        const c = buildChunk(startIdx + i);
        chunks.push(c);
        group.add(c);
      }
    }

    function update(carZ) {
      const targetStart = Math.floor(carZ / CHUNK_LEN) - 2;
      const targetEnd = targetStart + CHUNK_COUNT;

      // Fjern gamle chunks bagved bilen
      for (let i = chunks.length - 1; i >= 0; i--) {
        if (chunks[i].userData.idx < targetStart) {
          group.remove(chunks[i]);
          chunks.splice(i, 1);
        }
      }

      // Tilføj nye chunks foran bilen
      const existing = new Set(chunks.map(c => c.userData.idx));
      for (let idx = targetStart; idx < targetEnd; idx++) {
        if (!existing.has(idx)) {
          const c = buildChunk(idx);
          chunks.push(c);
          group.add(c);
        }
      }
    }

    function setBiome(name, centerZ) {
      currentBiome = BIOMES[name] ? name : 'summer';
      const b = BIOMES[currentBiome];
      groundTex = window.SlowTextures.createGrassTexture(b.groundBase, b.groundAccent);
      groundMat.map = groundTex;
      groundMat.needsUpdate = true;
      resetChunks(centerZ);
      return b;
    }

    resetChunks(0);

    return {
      BIOMES,
      getRoadX,
      getRoadSlopeX,
      getRoadY,
      getTerrainY,
      update,
      setBiome
    };
  }

  return { createWorld, BIOMES };
})();
