
window.SlowTextures = (function () {
  function createAsphaltTexture() {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext('2d');

    // Grundfarve asfalt
    ctx.fillStyle = '#3b4048';
    ctx.fillRect(0, 0, 512, 512);

    // Fin korn-støj for realistisk overflade
    for (let i = 0; i < 18000; i++) {
      const x = Math.random() * 512;
      const y = Math.random() * 512;
      const shade = 48 + Math.floor(Math.random() * 32);
      ctx.fillStyle = `rgba(${shade},${shade + 2},${shade + 5},0.35)`;
      ctx.fillRect(x, y, 2, 2);
    }

    // Subtile hjulspor
    ctx.fillStyle = 'rgba(22, 24, 28, 0.22)';
    ctx.fillRect(110, 0, 68, 512);
    ctx.fillRect(334, 0, 68, 512);

    // Hvide kantstriber
    ctx.fillStyle = 'rgba(240, 243, 246, 0.85)';
    ctx.fillRect(22, 0, 12, 512);
    ctx.fillRect(478, 0, 12, 512);

    // Stiplet midterlinje
    ctx.fillStyle = 'rgba(245, 224, 150, 0.88)';
    for (let y = 0; y < 512; y += 128) {
      ctx.fillRect(250, y + 16, 12, 72);
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 8;
    return tex;
  }

  function createGrassTexture(baseHex, accentHex) {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = baseHex;
    ctx.fillRect(0, 0, 256, 256);

    for (let i = 0; i < 6500; i++) {
      const x = Math.random() * 256;
      const y = Math.random() * 256;
      ctx.fillStyle = i % 2 === 0 ? accentHex : 'rgba(0,0,0,0.06)';
      ctx.fillRect(x, y, 2 + Math.random() * 2, 2 + Math.random() * 3);
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(3, 3);
    return tex;
  }

  return {
    createAsphaltTexture,
    createGrassTexture
  };
})();
