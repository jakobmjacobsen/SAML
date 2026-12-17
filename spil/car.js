
window.SlowCar = (function () {
  function createCar(scene) {
    const root = new THREE.Group();
    const bodyTilt = new THREE.Group();
    root.add(bodyTilt);

    // Karrosseri (minimalistisk, blød elbil/cabriolet)
    const paintMat = new THREE.MeshStandardMaterial({
      color: 0xe8edf2,
      roughness: 0.25,
      metalness: 0.35
    });
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0x1e242b,
      roughness: 0.7,
      metalness: 0.2
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x26384d,
      roughness: 0.1,
      metalness: 0.7,
      transparent: true,
      opacity: 0.78
    });
    const tailMat = new THREE.MeshStandardMaterial({
      color: 0xff3b30,
      emissive: 0x550000,
      emissiveIntensity: 0.9
    });

    const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.95, 0.56, 4.1), paintMat);
    chassis.position.y = 0.58;
    chassis.castShadow = true;
    chassis.receiveShadow = true;
    bodyTilt.add(chassis);

    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.52, 1.95), glassMat);
    cabin.position.set(0, 1.06, -0.2);
    cabin.castShadow = true;
    bodyTilt.add(cabin);

    const roof = new THREE.Mesh(new THREE.BoxGeometry(1.64, 0.1, 1.85), paintMat);
    roof.position.set(0, 1.34, -0.22);
    roof.castShadow = true;
    bodyTilt.add(roof);

    // Forlygter
    const headMat = new THREE.MeshStandardMaterial({
      color: 0xfff8dc,
      emissive: 0xfff3c4,
      emissiveIntensity: 1.4
    });
    const hlL = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.16, 0.08), headMat);
    hlL.position.set(-0.62, 0.64, 2.04);
    const hlR = hlL.clone();
    hlR.position.x = 0.62;
    bodyTilt.add(hlL, hlR);

    // Baglygter
    const tlL = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.14, 0.08), tailMat);
    tlL.position.set(-0.6, 0.64, -2.04);
    const tlR = tlL.clone();
    tlR.position.x = 0.6;
    bodyTilt.add(tlL, tlR);

    // Hjul
    const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.28, 16);
    wheelGeo.rotateZ(Math.PI / 2);
    const wheelPositions = [
      [-0.96, 0.36, 1.25],
      [0.96, 0.36, 1.25],
      [-0.96, 0.36, -1.25],
      [0.96, 0.36, -1.25]
    ];
    const wheels = wheelPositions.map(([x, y, z]) => {
      const w = new THREE.Mesh(wheelGeo, trimMat);
      w.position.set(x, y, z);
      w.castShadow = true;
      root.add(w);
      return w;
    });

    scene.add(root);

    return {
      root,
      bodyTilt,
      wheels,
      tailMat,
      state: {
        x: 0,
        y: 0,
        z: 0,
        heading: 0,
        speed: 0,
        steer: 0,
        distance: 0
      },
      reset(world) {
        this.state.z = 0;
        this.state.x = world.getRoadX(0);
        this.state.y = world.getRoadY(0);
        this.state.heading = Math.atan(world.getRoadSlopeX(0));
        this.state.speed = 0;
        this.state.steer = 0;
      }
    };
  }

  return { createCar };
})();
