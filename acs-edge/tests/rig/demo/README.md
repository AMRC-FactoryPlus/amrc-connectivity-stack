# Cell 4, the Edge Agent demo

Cell 4 is a made-up machining cell for showing multiple connections, derived metrics and preferred sources on a real ACS installation. A robot loads a CNC machine, and an oven bakes the parts. A simulated plant plays the hardware and runs all the time. The cell repeats every 2 minutes and the oven every 10.

| Device | What the device is | What the device shows |
| --- | --- | --- |
| `Robot_R1` | Six-axis robot | Joints read once a second from the controller, and 20 times a second from a trace when one is running |
| `CNC_M1` | Older machine with an added sensor kit | Two connections, with the controller required |
| `Oven_H1` | Stress-relief oven | Derived metrics from three temperature zones |
| `Safety_PLC` | Guard, e-stop and light curtain | A device whose gateway gets swapped |
| `Energy_Cell4` | Electricity meter | Mean, peak and demand for each minute |
| `Hall_Environment` | Climate sensor | Dew point on a timer |

Load the demo on a test installation only. The headers of `../load-demo.ts` and `manifests.ts` say how to deploy the plant and load the devices. The header of `../demo-run.ts` describes `demo do`, `demo check` and `demo walk`.

## Walkthrough

Steps in the Admin UI start at the `Demo_Cell4_Edge` node. Every save reloads the node's Edge Agent, so its devices go offline and return within a minute.

### Multiple connections

1. Open `CNC_M1` and look at Connections. The CNC reads `M1-Controller` over OPC UA and `M1-Sensors` over MQTT, and `M1-Controller` is marked Required. `Robot_R1` has three connections.
2. Run `demo do plc-down 60`. `Safety_PLC` goes offline because the PLC is its only connection. `Robot_R1` stays online and raises a connection alert. Both recover.
3. Run `demo do m1-controller-down 45`. `CNC_M1` goes offline although its sensors still work, because the controller is required.
4. Open the `Cell4-PLC` connection and press Delete Connection. The delete is refused, and the message names the devices that use the connection.

### Derived metrics

5. On `Oven_H1`, make `Temperature/Control_Zone_F` a derived Scale rule on `Zones/2/Temp_C` with the °C to °F preset.
6. Make `Display/Control_Zone_C` a Scale rule on the same metric. The editor warns that a result with a fraction is null for an integer type. Tick Round, and save.
7. Choose `Temperature/Mean_C` and open Preview, then Recent data. The preview works from recorded values, which leave out changes inside the deadband, so it can show gaps that the published metric doesn't have.
8. Run `demo do env-climate-fail 60`. `Climate/Dew_Point_C` becomes null within 40 seconds, and the hall's CO₂ reading carries on.
9. Run `demo do break-rule`. Only `Batch/Broken` is null. Run `demo do heal` to remove the faulty rule.

### Preferred source

10. Run `demo do capture 15`. The stream waits for the robot's next move, then the joints update 20 times a second. When the stream ends, the joints return to the controller.
11. Run `demo do capture 30 --offset 0.6`. The trace disagrees with the controller, so `Preferred_Source/R1-Stream/Fault` becomes `Disagreement`. Run `demo do capture 15` to clear the fault.

### Swapping a gateway

12. On `Safety_PLC`, add the connection `Cell4-PLC-B`. The dialog warns that the Edge Agent's pod restarts. Then use Move metrics from `Cell4-PLC` to `Cell4-PLC-B`, and save. Do the same on `Robot_R1`.
13. Run `demo do plc-down 60` again. `Safety_PLC` stays online this time. Run `demo reset` to put the demo back.
