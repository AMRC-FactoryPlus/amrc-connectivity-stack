# The ConfigDB object model

The ConfigDB object model is the set of rules for classes, ranks, membership, ownership and deletion in ConfigDB. You need the model to make sense of the Admin's ConfigDB page, to write grants on classes, or to call the ConfigDB API.

## Why the object model matters

Almost everything ACS knows about is a ConfigDB object: devices, edge clusters, schemas, people, services, permissions and the nodes of the ISA-95 hierarchy. ACS groups those objects into classes, and other services rely on the classes:

- A grant can target a class and cover every object in it.
- An Auth group of people is a class of principals.
- The ISA-95 levels are classes of hierarchy nodes.

The rules of the model decide, for example, whether an existing grant covers a new device. The main points are these:

- Every object is identified by a UUID (a universally unique identifier, such as `18773d6d-a70d-443a-b29a-3f1583195290`). An object's name is only a label, stored in the **General information** application.
- An object can be a member of many classes. Its one **primary class** tells people what kind of thing the object is.
- A class has **members** (one rank lower) and **subclasses** (the same rank). ConfigDB expands both, so a member of a subclass is also a member of the class above it.
- Every object has a **rank**: individuals are rank 0, classes of individuals are rank 1, classes of those are rank 2, and ConfigDB goes up to rank 3.
- Every object has an **owner**, which matters for grants on the special target **Mine**.

## Notation

The theory uses this notation:

- A _Name in italics_ is the name of an object.
- _Member_ ∈ _Class_ means that _Member_ is a member of _Class_.
- _Subclass_ ⊂ _Superclass_ means that _Subclass_ is a subclass of _Superclass_.
- 𝒫 _Class_ is the power set of _Class_, defined in the next section.
- _One_ = _Two_ means that _One_ and _Two_ are names for the same individual, or that the classes _One_ and _Two_ have the same members.

## The theoretical model

For readers who know the term, the model is a restricted version of NBG set theory. The model uses these concepts:

- A **class** is a collection of things. There need be no obvious connection between the things in a class, but given anything at all it must be possible to decide whether it is in the class or not.
- Classes are defined entirely by their members. If two classes have the same members they are equal, and there are two names for one class.
- An **object** is a member of a class. Objects in Factory+ are either individuals or sets. An object may be a member of any number of classes, but every object must be a member of at least one.
- An **individual** is anything that is not a class. Every real physical object is an individual. Some things in ACS are classified as individuals where in theory they should be classes.
- A **set** is both a class and an object: a class that is a member of another class. Every class Factory+ defines is a set.
- If every member of class A is also a member of class B, then A is a **subclass** of B. Every class is a subclass of itself.
- The **rank** of an object says how deeply the object is nested in classes within classes. Individuals are rank 0, rank 1 classes contain only individuals, rank 2 classes contain only rank 1 classes, and so on. Factory+ allows only objects that fit one of these ranks, so a class of mixed rank is not allowed.
- The **power set** of a class A is the class of all subclasses of A. The power set contains A and is always one rank higher than A. Factory+ does not implement power sets explicitly, but some places use the idea.

By convention a class name is singular and describes one member, so the class of all trees is _Tree_ and not _Trees_. The words _group_, _set_, _type_ and _kind_ in a class name normally mean the class is a class of classes. More exactly, _Foo group_ normally means 𝒫 _Foo_ (every collection of Foos). _Foo type_ means a partition of _Foo_: a subclass of 𝒫 _Foo_ in which every member of _Foo_ is a member of exactly one member of _Foo type_.

The class _Individual_ contains every individual (rank 0 object). _Individual_ is a rank 1 class and the superclass of every rank 1 class. In the same way _Rank 1 class_ is a rank 2 class that contains every rank 1 class and is the superclass of every rank 2 class (_Rank 1 class_ is the power set of _Individual_). In principle the ranks go on for ever.

Rank limits what a class can contain. A subclass always has the same rank as its parent class, and a member is always one rank lower than its class. Under these rules no class can be a member of itself. A class that contained itself would allow classes for which nobody could decide whether some things were members or not.

### An example from ACS

The ISA-95 hierarchy uses all three of the lower ranks:

- Each node of a site's ISA-95 vocabulary, such as the site `Site A`, is an individual (rank 0).
- _ISA-95 Site_ is a rank 1 class, and `Site A` is one of its members. _ISA-95 Enterprise_, _ISA-95 Area_, _ISA-95 Work Center_ and _ISA-95 Work Unit_ are the sibling classes of _ISA-95 Site_.
- _ISA-95 hierarchy level_ is a rank 2 class whose members are those five rank 1 classes.

The chain for the site is `Site A` ∈ _ISA-95 Site_ ∈ _ISA-95 hierarchy level_. Asking ConfigDB for the members of _ISA-95 Site_ lists every site in the vocabulary.

Auth uses the same model for groups. A group of principals is a class whose members are principals, so a grant to the group applies to every principal in the class, including principals added later. [Access control](access-control.md) explains grants.

## How ConfigDB implements the model

### Objects, names and registration

ConfigDB identifies objects and classes by UUID. If an object has a name, the name is in the object's entry in the **General information** application.

Every object has an entry in the **Object registration** application with these fields:

| Field | Meaning |
|---|---|
| `uuid` | The object's UUID |
| `rank` | The object's rank, as a number |
| `class` | The object's primary class |
| `owner` | The UUID of the principal that owns the object |
| `deleted` | A flag that ConfigDB stores and returns but does not act on itself |

The **primary class** is chosen to tell people what sort of thing the object is. Machines should not make decisions from the primary class, because the object's full set of classes is what counts.

### Members and subclasses

Clients add **direct** members and subclasses to a class through the API, and ConfigDB expands them recursively. With the direct relations `X ⊂ Y`, `A ⊂ X`, `B ∈ X` and `C ∈ A`, the membership and subclass queries also return `A ⊂ Y`, `B ∈ Y` and `C ∈ Y`. No meaning should be attached to whether a relation is direct or derived.

Each query or change needs a permission:

- Reading the derived members of a class needs the **Read class members** permission on the class, and reading its derived subclasses needs **Read class subclasses**.
- Reading the direct relations needs the permission to change them, which is **Write class members** or **Write class subclasses**, so a client with read-only access sees only the derived relations.
- Adding or removing a direct member needs **Write class members** on the class and **Write object memberships** on the object.
- Subclasses work the same way, with **Write class subclasses** and **Write class superclasses**.

ConfigDB removes redundant direct subclass relations. With `A ⊂ B` and `C ⊂ B`, adding `A ⊂ C` removes `A ⊂ B` as a direct relation, and `A ⊂ B` remains as a derived one.

### Rank classes

The rank superclasses _Individual_, _Rank 1 class_, _Rank 2 class_ and _Rank 3 class_ have well-known UUIDs. ConfigDB implements ranks up to _Rank 3 class_, and only a ConfigDB upgrade can add more. The highest rank has no `class` in its Object registration entry, because no UUID exists yet for the rank above it.

### Changing an object's class or rank

A PUT or PATCH to an object's Object registration entry can change its primary class, its rank or both.

- If the rank stays the same and the primary class changes, ConfigDB adds the object as a member of the new class, if the object is not one already, and keeps its other memberships.
- If the rank changes to or from rank 0, the request must change `rank` and `class` together, and the new class must be one rank higher than the new rank. ConfigDB removes every direct membership and subclass relation the object had, then makes the object a member of the new primary class only, so the object loses its old classes. A class that still has members or subclasses cannot become an individual.
- ConfigDB refuses any other rank change, such as rank 1 to rank 2, with `409`.

## Ownership

Every object has an owner principal, held in the `owner` field of its Object registration entry. When a client creates an object without naming an owner, the owner is the client's own principal. The one exception is the root principal (`admin@<REALM>`), whose objects are owned by the special object **Unowned**. If ConfigDB cannot resolve the client to a principal, ConfigDB refuses the request with `503`.

To change an object's owner, a client needs **Take ownership from** on the old owner and **Give ownership to** on the new one. Every client may take ownership from itself, and give ownership to itself or to Unowned, without a grant.

Ownership matters for grants. Auth has a special target, **Mine**, that stands for every object the principal owns, so a single grant can let every principal edit the things it created. Data Access, for example, records the creator of a dataset as its owner, and grants on Mine let that person manage the dataset.

## Deleting objects

Deleting an object with `DELETE /v2/object/<uuid>` needs the **Delete object** permission on the object. ConfigDB refuses with `409`, and lists the UUIDs in the way, if the object still has direct members or subclasses, or if the object is an application that still has entries. Otherwise ConfigDB removes the object and every configuration entry stored against it. The `deleted` flag in Object registration is separate and does not remove anything.

## The API

ConfigDB's v2 API at `configdb.<baseUrl>` serves the object model:

| Route | What the route does |
|---|---|
| `GET /v2/object` | Lists every object (needs **List objects**) |
| `POST /v2/object` | Creates an object in a class (needs **Create object** on the class, or **Create specific object** to choose the UUID) |
| `DELETE /v2/object/<uuid>` | Deletes an object |
| `GET /v2/object/rank` | Lists objects with their ranks |
| `GET /v2/class/<class>` | A class's derived members and subclasses |
| `GET /v2/class/<class>/member`, `/subclass` | A class's derived members or subclasses |
| `GET`, `PUT`, `DELETE /v2/class/<class>/direct/member/<uuid>` | Reads, adds or removes a direct member (`direct/subclass` works the same way) |
| `GET`, `PUT`, `PATCH`, `DELETE /v2/app/<app>/object/<uuid>` | Reads or writes one configuration entry, including Object registration and General information |

Every configuration entry has an ETag. A client that sends the ETag in `If-Match` can be sure no one else changed the entry since the client read it. ConfigDB also announces changes over the [notify/v2](../reference/notify-v2.md) WebSocket, so a client can watch a class's members or an entry instead of polling.

## Next steps

- [How ACS works](how-acs-works.md) shows where ConfigDB sits among the other services.
- The Factory+ [Configuration Store specification](https://factoryplus.app.amrc.co.uk/docs/services/configuration-store) defines the service that ConfigDB implements.
