
import * as THREE from
'https://cdn.jsdelivr.net/npm/three@0.180.0/build/three.module.js';

import { OrbitControls } from
'https://cdn.jsdelivr.net/npm/three@0.180.0/examples/jsm/controls/OrbitControls.js';

// Scene
const container = document.getElementById('building-view');

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9bb6ce);

// Camera
const camera = new THREE.PerspectiveCamera(
    45,
    container.clientWidth / container.clientHeight,
    0.1,
    1000
);

camera.position.set(18, 15, 22);

// Renderer
const renderer = new THREE.WebGLRenderer({
    antialias: true
});

renderer.setSize(
    container.clientWidth,
    container.clientHeight
);

renderer.setPixelRatio(
    Math.min(window.devicePixelRatio, 2)
);

renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

container.appendChild(renderer.domElement);

// Lighting
scene.add(new THREE.AmbientLight(0xffffff, 1.5));

const sunlight = new THREE.DirectionalLight(
    0xffffff, 3
);

sunlight.position.set(15, 25, 15);
sunlight.castShadow = true;
scene.add(sunlight);

// Building configuration
const floors = 5;
const floorHeight = 3;
const width = 10;
const depth = 8;
const totalHeight = floors * floorHeight;

const building = new THREE.Group();

// Main structure
const wallMaterial = new THREE.MeshStandardMaterial({
    color: 0xe5e0d7,
    roughness: 0.8
});

const structure = new THREE.Mesh(
    new THREE.BoxGeometry(
        width,
        totalHeight,
        depth
    ),
    wallMaterial
);

structure.position.y = totalHeight / 2;
structure.castShadow = true;
structure.receiveShadow = true;

building.add(structure);

// Window material
const glass = new THREE.MeshPhysicalMaterial({
    color: 0x78b7d5,
    metalness: 0.2,
    roughness: 0.15,
    transparent: true,
    opacity: 0.85
});

// Balcony materials
const balconyMaterial = new THREE.MeshStandardMaterial({
    color: 0xc4c4c4,
    metalness: 0.5,
    roughness: 0.4
});

// Generate floors
for (let floor = 0; floor < floors; floor++) {

    const y = floor * floorHeight + 1.7;

    // Front windows
    for (let col = 0; col < 3; col++) {

        const windowMesh = new THREE.Mesh(
            new THREE.BoxGeometry(1.7, 1.4, 0.12),
            glass
        );

        windowMesh.position.set(
            -3 + col * 3,
            y,
            depth / 2 + 0.07
        );

        building.add(windowMesh);
    }

    // Balcony slab
    const balcony = new THREE.Mesh(
        new THREE.BoxGeometry(2.8, 0.18, 1.5),
        balconyMaterial
    );

    balcony.position.set(
        0,
        floor * floorHeight + 0.2,
        depth / 2 + 0.7
    );

    building.add(balcony);

    // Balcony railings
    for (let i = 0; i < 9; i++) {

        const railing = new THREE.Mesh(
            new THREE.BoxGeometry(0.06, 0.9, 0.06),
            balconyMaterial
        );

        railing.position.set(
            -1.3 + i * 0.325,
            floor * floorHeight + 0.75,
            depth / 2 + 1.35
        );

        building.add(railing);
    }
}

// Roof
const roof = new THREE.Mesh(
    new THREE.BoxGeometry(width + 0.5, 0.4, depth + 0.5),
    new THREE.MeshStandardMaterial({
        color: 0x555d69
    })
);

roof.position.y = totalHeight + 0.2;
building.add(roof);

// Ground
const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(100, 100),
    new THREE.MeshStandardMaterial({
        color: 0x91a88b
    })
);

ground.rotation.x = -Math.PI / 2;
ground.position.y = -0.2;
ground.receiveShadow = true;

scene.add(ground);
scene.add(building);

// Controls
const controls = new OrbitControls(
    camera,
    renderer.domElement
);

controls.enableDamping = true;
controls.target.set(0, totalHeight / 2, 0);

// Animation
function animate() {
    requestAnimationFrame(animate);

    controls.update();
    renderer.render(scene, camera);
}

animate();

// Responsive layout
window.addEventListener('resize', () => {

    camera.aspect =
        container.clientWidth / container.clientHeight;

    camera.updateProjectionMatrix();

    renderer.setSize(
        container.clientWidth,
        container.clientHeight
    );
});
