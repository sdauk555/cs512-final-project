const FlightMovement = (() => {
  const maxSpeed = 80.0;
  const maxRollRate = 2.0;
  const maxPitchRate = 1.0;
  const rollAcceleration = 3.0;
  const cameraResponseTime = 0.1;
  const pitchAcceleration = 3.0;
  const rudderRate = 0.3;
  const levelingRate = 0.6;
  const maxLevelingSpeed = 0.8;

  function writeRotationMatrix(matrix, [x, y, z, w]) {
    // WebGL reads the matrix by columns. The third column is local +Z.
    matrix.set([
      1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w),
      2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w),
      2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y),
    ]);
  }

  function integrateRate(rate, acceleration, dt, min, max) {
    const next = Math.min(max, Math.max(min, rate + acceleration * dt));
    const rampTime = acceleration ? Math.min(dt, (next - rate) / acceleration) : dt;
    return {
      rate: next,
      displacement: (rate + next) * rampTime / 2 + next * (dt - rampTime),
    };
  }

  // Rate of change in direction of input or return to neutral state if no input
  function stepRate(rate, input, acceleration, maxRate, dt) {
    return input
      ? integrateRate(rate, input * acceleration, dt, -maxRate, maxRate)
      : integrateRate(rate, -Math.sign(rate) * acceleration, dt, Math.min(0, rate), Math.max(0, rate));
  }

  function create(initialPosition) {
    const position = new Float32Array(initialPosition);
    const rotationMatrix = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    const orientation = [0, 0, 0, 1];
    const cameraOrientation = orientation.slice();
    const cameraRotationMatrix = rotationMatrix.slice();
    let speed = 0;
    let rollRate = 0;
    let pitchRate = 0;

    function rotateLocal(axisX, axisY, axisZ, angle) {
      const [x, y, z, w] = orientation;
      const sine = Math.sin(angle / 2);
      const dx = axisX * sine;
      const dy = axisY * sine;
      const dz = axisZ * sine;
      const dw = Math.cos(angle / 2);

      // Post-multiply to apply the rotation in aircraft-local coordinates.
      orientation[0] = w * dx + x * dw + y * dz - z * dy;
      orientation[1] = w * dy - x * dz + y * dw + z * dx;
      orientation[2] = w * dz + x * dy - y * dx + z * dw;
      orientation[3] = w * dw - x * dx - y * dy - z * dz;
    }

    function normalize(quaternion) {
      const length = Math.hypot(...quaternion);
      for (let i = 0; i < 4; i++) quaternion[i] /= length;
    }

    function updateCameraRotation(dt) {
      const blend = -Math.expm1(-dt / cameraResponseTime);
      const dot = cameraOrientation.reduce((sum, value, i) => sum + value * orientation[i], 0);
      // Quaternions q and -q describe the same rotation. Use the shorter arc.
      const sign = dot < 0 ? -1 : 1;
      const angle = Math.acos(Math.min(1, Math.abs(dot)));
      const sine = Math.sin(angle);
      const fromWeight = sine > 1e-6 ? Math.sin((1 - blend) * angle) / sine : 1 - blend;
      const toWeight = sine > 1e-6 ? Math.sin(blend * angle) / sine : blend;
      for (let i = 0; i < 4; i++) {
        cameraOrientation[i] = fromWeight * cameraOrientation[i] + sign * toWeight * orientation[i];
      }
      normalize(cameraOrientation);
      writeRotationMatrix(cameraRotationMatrix, cameraOrientation);
    }

    // Angles are radians and acceleration is in world units per second squared.
    function update(dt, { acceleration = 0, pitchInput = 0, rollInput = 0, yawInput = 0, levelFlight = false } = {}) {
      const pitchStep = stepRate(pitchRate, pitchInput, pitchAcceleration, maxPitchRate, dt);
      const rollStep = stepRate(rollRate, rollInput, rollAcceleration, maxRollRate, dt);
      pitchRate = pitchStep.rate;
      rollRate = rollStep.rate;

      let levelPitch = 0;
      let levelRoll = 0;
      if (levelFlight && !pitchInput) {
        const noseAngle = Math.asin(Math.max(-1, Math.min(1, -rotationMatrix[7])));
        levelPitch = Math.max(-maxLevelingSpeed, Math.min(maxLevelingSpeed, -noseAngle * levelingRate)) * dt;
      }
      // Bank angle is ambiguous near vertical flight.
      if (levelFlight && !rollInput && Math.abs(rotationMatrix[7]) < 0.95) {
        const bankAngle = Math.atan2(-rotationMatrix[1], rotationMatrix[4]);
        levelRoll = Math.max(-maxLevelingSpeed, Math.min(maxLevelingSpeed, -bankAngle * levelingRate)) * dt;
      }

      rotateLocal(1, 0, 0, pitchStep.displacement + levelPitch);  // pitch
      rotateLocal(0, 0, -1, rollStep.displacement + levelRoll);   // roll
      rotateLocal(0, 1, 0, -yawInput * rudderRate * dt);          // yaw

      normalize(orientation);
      writeRotationMatrix(rotationMatrix, orientation);
      updateCameraRotation(dt);

      const speedStep = integrateRate(speed, acceleration, dt, 0, maxSpeed);
      speed = speedStep.rate;
      const distance = speedStep.displacement;
      position[0] -= rotationMatrix[6] * distance;
      position[1] -= rotationMatrix[7] * distance;
      position[2] -= rotationMatrix[8] * distance;
    }

    return { position, rotationMatrix, cameraRotationMatrix, update, get speed() { return speed; } };
  }

  function createWingTrails(context, focalLength) {
    const lifetime = 0.8;
    const sampleInterval = 1 / 30;
    const samples = [];
    let elapsed = 0;
    let nextSampleTime = 0;

    function draw(dt, aircraft, camera, aspect) {
      const { width, height } = context.canvas;
      context.clearRect(0, 0, width, height);
      elapsed += dt;
      while (samples.length && elapsed - samples[0].time >= lifetime) samples.shift();

      const { position, rotationMatrix: plane, cameraRotationMatrix: view } = aircraft;
      const strength = Math.min(1, Math.max(0, (aircraft.speed - 10) / 25));
      // The tip chord in plane.js runs from local Z 0.31 to 0.61.
      const tips = [-1.8, 1.8].map(x => [0, 1, 2].map(i =>
        position[i] + x * plane[i] - 0.05 * plane[i + 3] + 0.46 * plane[i + 6]));

      const cy = Math.cos(camera.yaw), sy = Math.sin(camera.yaw);
      const cp = Math.cos(camera.pitch), sp = Math.sin(camera.pitch);
      function project(point) {
        const x = point[0] - position[0];
        const y = point[1] - position[1];
        const z = point[2] - position[2];
        const viewX = x * view[0] + y * view[1] + z * view[2];
        const viewY = x * view[3] + y * view[4] + z * view[5];
        const viewZ = x * view[6] + y * view[7] + z * view[8];
        const orbitX = cy * viewX - sy * viewZ;
        const orbitZ = sy * viewX + cy * viewZ;
        const orbitY = cp * viewY - sp * orbitZ;
        const depth = camera.distance - (sp * viewY + cp * orbitZ);
        if (depth <= 0.1) return null;
        const scale = focalLength / depth;
        return [(1 + orbitX * scale / aspect) * width / 2, (1 - orbitY * scale) * height / 2];
      }

      const current = { time: elapsed, strength, tips };
      context.strokeStyle = "#bde9ff";
      context.lineWidth = 1.5;
      context.lineCap = "round";
      for (let wing = 0; !camera.firstPerson && wing < 2; wing++) {
        let previous = project(tips[wing]);
        for (let i = samples.length - 1; i >= 0; i--) {
          const sample = samples[i];
          const point = project(sample.tips[wing]);
          if (point && previous && sample.strength > 0) {
            const freshness = 1 - (elapsed - sample.time) / lifetime;
            context.globalAlpha = 0.6 * sample.strength * freshness ** 2;
            context.beginPath();
            context.moveTo(...previous);
            context.lineTo(...point);
            context.stroke();
          }
          previous = point;
        }
      }
      context.globalAlpha = 1;
      if (elapsed >= nextSampleTime) {
        samples.push(current);
        nextSampleTime = elapsed + sampleInterval;
      }
    }

    return { draw };
  }

  function attachControls(canvas) {
    const keys = new Set();
    const chasePitch = 0.22;
    const camera = { firstPerson: false, pitch: chasePitch, yaw: 0, distance: 11 };
    const flightKeys = [
      "KeyW", "KeyS", "KeyA", "KeyD", "KeyQ", "KeyE", "KeyL", "ArrowUp", "ArrowDown",
      "ShiftLeft", "ShiftRight", "ControlLeft", "ControlRight",
    ];

    window.addEventListener("keydown", event => {
      if (flightKeys.includes(event.code)) {
        event.preventDefault();
        keys.add(event.code);
      }
      if (event.repeat || (event.code !== "KeyC" && event.code !== "KeyV")) return;
      camera.firstPerson = event.code === "KeyC" && !camera.firstPerson;
      camera.pitch = camera.firstPerson ? 0 : chasePitch;
      camera.yaw = 0;
    });
    window.addEventListener("keyup", event => keys.delete(event.code));
    window.addEventListener("blur", () => keys.clear());

    canvas.addEventListener("click", () => {
      if (document.pointerLockElement !== canvas) {
        canvas.requestPointerLock?.()?.catch(() => {}); // The browser can decline capture after Escape.
      }
    });
    window.addEventListener("mousemove", event => {
      if (document.pointerLockElement !== canvas) return;
      camera.yaw -= event.movementX * 0.01;
      camera.pitch = Math.min(1.55, Math.max(-1.55, camera.pitch + event.movementY * 0.01));
    });

    function readFlightInput() {
      const throttleUp = keys.has("ArrowUp") || keys.has("ShiftLeft") || keys.has("ShiftRight");
      const throttleDown = keys.has("ArrowDown") || keys.has("ControlLeft") || keys.has("ControlRight");
      return {
        acceleration: throttleUp || throttleDown
          ? 20 * (Number(throttleUp) - Number(throttleDown)) : -2,
        pitchInput: Number(keys.has("KeyS")) - Number(keys.has("KeyW")),
        rollInput: Number(keys.has("KeyD")) - Number(keys.has("KeyA")),
        yawInput: Number(keys.has("KeyE")) - Number(keys.has("KeyQ")),
        levelFlight: keys.has("KeyL"),
      };
    }

    return { camera, readFlightInput };
  }

  return { create, attachControls, createWingTrails };
})();
