# useStore

`useStore` (`src/store/useStore.ts`) makes a Pinia store that holds every object of one ConfigDB class, joined with the config entries of the applications you name. The store keeps itself up to date as the ConfigDB changes. Most of the ACS Admin's lists, such as devices, nodes, connections and schemas, come from stores made with `useStore`. The [developer guide](developer-guide.md) shows where `useStore` fits in the Admin.

## Make a store

```javascript
useStore(name, classUUID, appBindings = {})
```

- `name` is the Pinia store id. It must be unique, because `useStore` returns the existing store definition when the name is already in use.
- `classUUID` is the ConfigDB class whose members the store holds.
- `appBindings` (optional) names the application config to join to each object, as [Eager bindings](#eager-bindings) describes.

`useStore` returns a Pinia store definition, so each store module calls `useStore` and then calls the result:

```javascript
import { UUIDs } from '@amrc-factoryplus/service-client'
import { useStore } from '@store/useStore.ts'

export const useDeviceStore = () => useStore(
  'device',
  UUIDs.Class.Device,
  {
    deviceInformation: UUIDs.App.DeviceInformation,
    sparkplugAddress: UUIDs.App.SparkplugAddress,
    placement: UUIDs.App.ISA95Placement,
  }
)()
```

Each entry in the store's `data` is the object as the object store names it (`uuid`, `name` and `class`), plus one field for each binding.

## Eager bindings

Eager bindings are watched from the moment the store starts. An eager binding is either direct or nested.

**A direct binding** maps a field name to an application UUID. The field holds the object's config entry in that application, or `null` if it has none. When the entry has a `uuid` property, the store also sets `<field>_uuid` to that UUID.

```javascript
{
  deviceInformation: UUIDs.App.DeviceInformation,
}
```

**A nested binding** also resolves UUIDs that the config entry refers to. `app` is the application of the entry itself. Each key of `appBindings` is a dot path to a UUID inside the entry, and its value is the application to look that UUID up in.

```javascript
export const useConnectionStore = () => useStore(
  'connection',
  UUIDs.Class.EdgeAgentConnection,
  {
    configuration: {
      app: UUIDs.App.ConnectionConfiguration,
      appBindings: {
        driver: UUIDs.App.DriverDefinition,
        'topology.cluster': UUIDs.App.EdgeClusterConfiguration,
      }
    }
  }
)()
```

Here `configuration` holds the connection's `ConnectionConfiguration` entry, with two changes (a UUID with no entry in its application is replaced by `null`):

- `configuration.driver` is replaced by the driver's `DriverDefinition` entry, and `configuration.driver_uuid` keeps the original UUID.
- `configuration.topology.cluster` is replaced by the cluster's `EdgeClusterConfiguration` entry, and `configuration.topology.cluster_uuid` keeps the original UUID.

Use one form or the other for a field. An object literal with the same key twice keeps only the last value, so you cannot give one field both forms.

## Lazy bindings

Lazy bindings resolve a UUID in one object on request:

```javascript
const deviceStore = useDeviceStore()

await deviceStore.loadAdditionalBindings(deviceUuid, {
  'deviceInformation.node': UUIDs.App.EdgeAgentDeployment,
})
```

Each key is a dot path to a UUID in the object, and each value is the application to look the UUID up in. The UUID at that path is replaced by the config entry. Only string values (application UUIDs) are accepted, and a path that does not hold a UUID is skipped.

`clearAdditionalBindings(uuid)` stops watching the lazy bindings for that object.

> [!NOTE]
> The store rebuilds an object whenever the class or one of its eager bindings changes, and the rebuilt object has no lazily bound values until their own application next changes. Use an eager binding for data a page needs to keep.

## Lifecycle

| Action | What it does |
|---|---|
| `start()` | Starts watching. A second call while the store is already watching or starting does nothing, so every page and panel that needs the store can call it as it mounts |
| `storeReady()` | Waits until the service client is signed in, the store has received data and it is not loading |
| `synchronise()` | Stops and starts the store again, then waits for `storeReady()`. Use it after a write when you need the store to show the result before you go on |
| `stop()` | Stops watching and drops every lazy binding |
| `loadAdditionalBindings(uuid, bindings)` | Adds lazy bindings to one object. See [Lazy bindings](#lazy-bindings) |
| `clearAdditionalBindings(uuid)` | Removes the lazy bindings of one object |

## State

```typescript
interface StoreState {
  data: StoreData[]         // the class members, with their bound data
  loading: boolean          // true until the first data arrives, and while lazy bindings load
  rxsub: Subscription | null // the main subscription, null when stopped
  starting: boolean         // true while start() is setting up
  ready: boolean            // true once data has arrived, false after stop()
  additionalBindings: Map<string, { bindings, subscription }> // lazy bindings by object UUID
}
```

## Wait for a store

The store's `storeReady()` method and the `storeReady(store)` helper wait for different things:

- The store's own `storeReady()` method waits for the service client, then for `ready` to be true and `loading` to be false.
- The `storeReady(store)` helper in `src/store/useStoreReady.js` waits only for `ready` to be true.

Call the method when you need the data settled, for example before you read a value a lazy binding loads. The helper is enough to know the first data has arrived.

## Use a store in a component

```vue
<script>
import { useDeviceStore } from '@store/useDeviceStore.js'

export default {
  props: {
    deviceId: String,
  },

  setup () {
    return { d: useDeviceStore() }
  },

  computed: {
    device () {
      return this.d.data.find(e => e.uuid === this.deviceId) || {}
    },
  },

  async mounted () {
    await this.d.start()
    await this.d.storeReady()
  },
}
</script>
```

The `@store` alias points at `src/store/` (`vite.config.js`, `jsconfig.json`).
