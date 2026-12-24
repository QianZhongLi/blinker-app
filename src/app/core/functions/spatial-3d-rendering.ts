export function createSpatialSampleCorners(): Array<{ x: number; y: number }> {
  return [
    { x: 120, y: 90 }, { x: 880, y: 90 },
    { x: 880, y: 310 }, { x: 700, y: 310 },
    { x: 700, y: 610 }, { x: 390, y: 610 },
    { x: 390, y: 505 }, { x: 120, y: 505 }
  ];
}

export function spatialViewportFov(baseFov: number, width: number, height: number): number {
  // Keep the field of view on the shorter edge. A tall host must not crop
  // the model horizontally or require resetting the user's orbit/zoom.
  const aspect = Math.max(1, width) / Math.max(1, height);
  return 2 * Math.atan(Math.tan(baseFov * Math.PI / 360) / Math.min(1, aspect)) * 180 / Math.PI;
}

export function configureSpatialRenderer(THREE: any, renderer: any) {
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputEncoding = THREE.sRGBEncoding;
  if (typeof THREE.NoToneMapping !== 'undefined') renderer.toneMapping = THREE.NoToneMapping;
  renderer.toneMappingExposure = 1;
}

export function configureSpatialScene(THREE: any, scene: any, glbMode: boolean) {
  scene.background = new THREE.Color(glbMode ? 0xf2f3ee : 0xd7dde2);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8e9ba5, glbMode ? 1.3 : 0.86));
  if (glbMode) scene.add(new THREE.AmbientLight(0xffffff, 0.5));

  const keyLight = new THREE.DirectionalLight(0xffffff, glbMode ? 1.0 : 0.78);
  keyLight.position.set(8, 14, 6);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(1024, 1024);
  scene.add(keyLight);

  if (glbMode) {
    const fillLight = new THREE.DirectionalLight(0xffffff, 0.45);
    fillLight.position.set(-7, 9, -10);
    scene.add(fillLight);
  }
}

export function convertSpatialGlbMaterials(THREE: any, root: any): any[] {
  const meshes: any[] = [];
  root.traverse((object: any) => {
    if (!object?.isMesh) return;
    object.castShadow = true;
    object.receiveShadow = true;
    meshes.push(object);
    const toUnlit = (material: any) => {
      if (!material) return material;
      const basic = new THREE.MeshBasicMaterial({
        map: material.map || null,
        color: material.color ? material.color.clone() : new THREE.Color(0xffffff),
        transparent: !!material.transparent,
        opacity: typeof material.opacity === 'number' ? material.opacity : 1,
        alphaTest: material.alphaTest || 0,
        side: typeof material.side === 'number' ? material.side : THREE.FrontSide,
        vertexColors: !!material.vertexColors
      });
      material.dispose?.();
      return basic;
    };
    object.material = Array.isArray(object.material)
      ? object.material.map(toUnlit)
      : toUnlit(object.material);
  });
  return meshes;
}

export function computeSpatialRobustBox(THREE: any, root: any): any {
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  const vertex = new THREE.Vector3();
  root.updateMatrixWorld(true);
  root.traverse((object: any) => {
    if (!object?.isMesh) return;
    const position = object.geometry?.getAttribute?.('position');
    if (!position?.count) return;
    const step = Math.max(1, Math.floor(position.count / 20000));
    for (let index = 0; index < position.count; index += step) {
      vertex.set(position.getX(index), position.getY(index), position.getZ(index))
        .applyMatrix4(object.matrixWorld);
      xs.push(vertex.x);
      ys.push(vertex.y);
      zs.push(vertex.z);
    }
  });
  if (xs.length < 3) return new THREE.Box3().setFromObject(root);

  xs.sort((a, b) => a - b);
  ys.sort((a, b) => a - b);
  zs.sort((a, b) => a - b);
  const pick = (sorted: number[], ratio: number) =>
    sorted[Math.max(0, Math.min(sorted.length - 1, Math.floor(ratio * sorted.length)))];
  return new THREE.Box3(
    new THREE.Vector3(pick(xs, 0.02), pick(ys, 0.02), pick(zs, 0.02)),
    new THREE.Vector3(pick(xs, 0.98), pick(ys, 0.98), pick(zs, 0.98))
  );
}
