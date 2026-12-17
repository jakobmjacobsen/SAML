(function () {
  const wrap = document.getElementById('canvas-wrap');
  const speedEl = document.getElementById('speed-val');
  const distEl = document.getElementById('dist-val');
  const biomeSelect = document.getElementById('biome-select');
  const camBtn = document.getElementById('cam-btn');
  const autoBtn = document.getElementById('auto-btn');
  const resetBtn = document.getElementById('reset-btn');

  // Renderer
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  wrap.appendChild(renderer.domElement);

  // Scene & tåge
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xcbe5f6);
  scene.fog = new THREE.FogExp2(0xc5e0f2, 0.0042);

  // Kamera
  const camera = new THREE.PerspectiveCamera(
    62,
    window.innerWidth / window.innerHeight,
    0.2,
    600
  );

  // Lys
  const hemiLight = new THREE.HemisphereLight(0x9ec5e6, 0x4c6244, 0.95);
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight(0xfff5d8, 2.1);
  sunLight.position.set(60, 90, 40);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(1024, 1024);
  sunLight.shadow.camera.near = 10;
  sunLight.shadow.camera.far = 260;
  const d = 65;
  sunLight.shadow.camera.left = -d;
  sunLight.shadow.camera.right = d;
  sunLight.shadow.camera.top = d;
  sunLight.shadow.camera.bottom = -d;
  scene.add(sunLight);
  scene.add(sunLight.target);

  // Solskive i horisonten
  const sunDisc = new THREE.Mesh(
    new THREE.SphereGeometry(14, 20, 20),
    new THREE.MeshBasicMaterial({ color: 0xfff3cc, fog: false })
  );
  scene.add(sunDisc);

  // Verden og bil
  const world = window.SlowWorld.createWorld(scene);
  const car = window.SlowCar.createCar(scene);
  car.reset(world);

  function applyBiomeVisuals(biomeObj) {
    scene.background = new THREE.Color(biomeObj.skyHorizon);
    scene.fog.color.setHex(biomeObj.fog);
    scene.fog.density = biomeObj.fogDensity;
    hemiLight.color.setHex(biomeObj.ambientColor);
    sunLight.color.setHex(biomeObj.sunColor);
    sunLight.intensity = biomeObj.sunIntensity;
    sunDisc.material.color.setHex(biomeObj.sunColor);
  }
  applyBiomeVisuals(world.BIOMES.summer);

  // Styring (tastatur + touch)
  const input = { left: false, right: false, gas: false, brake: false };
  const keyMap = {
    ArrowLeft: 'left', KeyA: 'left',
    ArrowRight: 'right', KeyD: 'right',
    ArrowUp: 'gas', KeyW: 'gas',
    ArrowDown: 'brake', KeyS: 'brake', Space: 'brake'
  };

  window.addEventListener('keydown', e => {
    if (keyMap[e.code]) {
      input[keyMap[e.code]] = true;
      if (e.code === 'Space') e.preventDefault();
    }
  });
  window.addEventListener('keyup', e => {
    if (keyMap[e.code]) input[keyMap[e.code]] = false;
  });

  function bindTouch(id, key) {
    const el = document.getElementById(id);
    const down = e => { e.preventDefault(); input[key] = true; el.classList.add('pressed'); };
    const up = e => { e.preventDefault(); input[key] = false; el.classList.remove('pressed'); };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointerleave', up);
    el.addEventListener('pointercancel', up);
  }
  bindTouch('btn-left', 'left');
  bindTouch('btn-right', 'right');
  bindTouch('btn-gas', 'gas');
  bindTouch('btn-brake', 'brake');

  // Kamera- og autopilot-tilstande
  const camModes = ['Tæt', 'Langt', 'Køler'];
  let camMode = 0;
  let autopilot = false;

  camBtn.addEventListener('click', () => {
    camMode = (camMode + 1) % camModes.length;
    camBtn.textContent = `Kamera: ${camModes[camMode]}`;
  });

  autoBtn.addEventListener('click', () => {
    autopilot = !autopilot;
    autoBtn.textContent = `Autopilot: ${autopilot ? 'Til' : 'Fra'}`;
    autoBtn.classList.toggle('active', autopilot);
  });

  resetBtn.addEventListener('click', () => car.reset(world));

  biomeSelect.addEventListener('change', () => {
    const b = world.setBiome(biomeSelect.value, car.state.z);
    applyBiomeVisuals(b);
  });

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // Main loop
  const clock = new THREE.Clock();
  const camTarget = new THREE.Vector3();
  const camPos = new THREE.Vector3();

  function animate() {
    requestAnimationFrame(animate);
    const dt = Math.min(clock.getDelta(), 0.05);
    const s = car.state;

    // Input eller autopilot
    let throttle = input.gas ? 1 : 0;
    let brake = input.brake ? 1 : 0;
    let steerInput = (input.left ? 1 : 0) - (input.right ? 1 : 0);

    if (autopilot) {
      throttle = s.speed < 22 ? 0.65 : 0.25;
      brake = 0;
      const lookZ = s.z + 16;
      const targetX = world.getRoadX(lookZ);
      const desiredHeading = Math.atan2(targetX - s.x, lookZ - s.z);
      let diff = desiredHeading - s.heading;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      steerInput = Math.max(-1, Math.min(1, diff * 3.2));
    }

    // Fysik & fart
    const maxSpeed = 38; // ca. 136 km/t
    if (throttle) {
      s.speed += 14.5 * throttle * dt;
    } else if (brake) {
      s.speed -= 28 * brake * dt;
    } else {
      s.speed *= Math.pow(0.55, dt); // blød motorbremse
    }
    s.speed = Math.max(-8, Math.min(maxSpeed, s.speed));

    // Styring
    s.steer += (steerInput - s.steer) * Math.min(1, dt * 7);
    const turnRate = (s.speed / 12) * 0.95;
    s.heading += s.steer * turnRate * dt;

    s.x += Math.sin(s.heading) * s.speed * dt;
    s.z += Math.cos(s.heading) * s.speed * dt;
    s.y = world.getTerrainY(s.x, s.z);
    s.distance += Math.abs(s.speed * dt);

    // Opdater bilmodel
    car.root.position.set(s.x, s.y, s.z);
    car.root.rotation.y = s.heading;

    const pitch = Math.atan(world.getRoadY(s.z + 1.5) - world.getRoadY(s.z - 1.5)) * 0.3;
    car.bodyTilt.rotation.x = -pitch;
    car.bodyTilt.rotation.z = -s.steer * Math.min(1, Math.abs(s.speed) / 20) * 0.08;

    car.wheels.forEach(w => {
      w.rotation.x += s.speed * dt * 2.5;
    });
    car.tailMat.emissiveIntensity = brake ? 3.0 : 0.8;

    // Opdater verden og lys så skygger altid følger bilen
    world.update(s.z);
    sunLight.position.set(s.x + 55, s.y + 85, s.z + 35);
    sunLight.target.position.set(s.x, s.y, s.z + 15);
    sunDisc.position.set(s.x + 120, s.y + 70, s.z + 320);

    // Kamera
    if (camMode === 0) {
      camPos.set(
        s.x - Math.sin(s.heading) * 9.5,
        s.y + 4.3,
        s.z - Math.cos(s.heading) * 9.5
      );
      camTarget.set(s.x + Math.sin(s.heading) * 8, s.y + 1.5, s.z + Math.cos(s.heading) * 8);
    } else if (camMode === 1) {
      camPos.set(
        s.x - Math.sin(s.heading) * 16.5,
        s.y + 8.0,
        s.z - Math.cos(s.heading) * 16.5
      );
      camTarget.set(s.x + Math.sin(s.heading) * 10, s.y + 1.2, s.z + Math.cos(s.heading) * 10);
    } else {
      camPos.set(
        s.x + Math.sin(s.heading) * 0.6,
        s.y + 1.85,
        s.z + Math.cos(s.heading) * 0.6
      );
      camTarget.set(s.x + Math.sin(s.heading) * 20, s.y + 1.4, s.z + Math.cos(s.heading) * 20);
    }
    camera.position.lerp(camPos, Math.min(1, dt * 8));
    camera.lookAt(camTarget);

    // HUD
    speedEl.textContent = Math.round(Math.abs(s.speed) * 3.6);
    distEl.textContent = (s.distance / 1000).toFixed(1);

    renderer.render(scene, camera);
  }

  animate();
})();
