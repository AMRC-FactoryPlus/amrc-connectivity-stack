# ACS Ingest
# What a Sparkplug birth says about each metric
# Copyright 2026 University of Sheffield

defmodule Ingest.Sparkplug.Metadata do
  @moduledoc """
  What a birth says about one of its metrics, kept to make sense of the
  metric's later DATA: its name, alias, datatype, unit (the `engUnit`
  property) and transient flag, the Factory+ instances and schemas it
  belongs to, and its device's ISA-95 hierarchy (see
  `Ingest.Sparkplug.Hierarchy`), which is the same for all of a birth's
  metrics.

  ## Factory+ instances and schemas

  These come from a Factory+ payload, whose `uuid` is
  `11ad7b32-1d32-4c4a-b0c9-fa049208939a`; for others the tops are
  `nil` and the chains empty.

    * Every birth metric whose name ends in `Schema_UUID` (so
      `MySchema_UUID` counts) gives the schema at its path, the name
      without its last segment. An empty path gives the top-level
      schema; a later one replaces an earlier one. `Instance_UUID`
      works the same way.
    * A path applies to a metric when the metric's name equals the
      path or starts with the path followed by `/`, as the Factory+
      framework says. So `Phases/1` applies to `Phases/1/Voltage` but
      not to `Phases/10/Voltage`.
    * `full` is the value for every path that applies, outermost
      first.
    * `bottom` is the value for the longest path that applies, which
      is the schema object that encloses the metric, or `""` if only
      the top level applies.
    * `uses` is the historian's `usesInstances` or `usesSchemas` tag:
      `top + ":" + full.join(":")`, as the JS writes it, where a `nil`
      top is `"null"` and a `nil` in the chain is `""`. It is `nil` if
      a value isn't a string or `nil`. It is made here, once per birth,
      because a string made for each point doubles the cost of
      encoding the point.

  The JS historian matched a path anywhere in the name, as a substring,
  and took the bottom in the birth's order rather than by depth, so
  `Phases/1` also matched `Phases/10/Voltage`. This module follows the
  framework rule instead, so for such metrics the tags differ from the
  JS historian's.

  A birth metric with no name can't be resolved this way, and is left
  out.
  """

  alias Ingest.Sparkplug.Hierarchy
  alias SparkplugB.Metric
  alias SparkplugB.Property

  @factory_plus "11ad7b32-1d32-4c4a-b0c9-fa049208939a"

  @enforce_keys [:name, :alias, :datatype, :unit, :transient, :instance, :schema, :hierarchy]
  defstruct @enforce_keys

  @typedoc """
  The top-level UUID, the bottom one, every one that applies, and the
  historian's tag for them.
  """
  @type chain :: %{top: term(), bottom: term(), full: [term()], uses: String.t() | nil}

  @type t :: %__MODULE__{
          name: String.t(),
          alias: non_neg_integer() | nil,
          datatype: SparkplugB.DataType.t() | non_neg_integer() | nil,
          unit: term(),
          transient: boolean(),
          instance: chain(),
          schema: chain(),
          hierarchy: Hierarchy.t()
        }

  @type index :: %{by_alias: %{non_neg_integer() => t()}, by_name: %{String.t() => t()}}

  @doc """
  The metadata for each named metric of a birth, paired with the metric,
  in the birth's order, and how many metrics had no name. `uuid` is the
  payload's.
  """
  @spec from_birth(String.t() | nil, [Metric.t()]) :: {[{Metric.t(), t()}], non_neg_integer()}
  def from_birth(uuid, metrics) do
    {named, nameless} = Enum.split_with(metrics, &is_binary(&1.name))
    {instance_top, instances} = uuids(uuid, named, "Instance_UUID")
    {schema_top, schemas} = uuids(uuid, named, "Schema_UUID")
    hierarchy = Hierarchy.from_birth(uuid, named)

    pairs =
      for metric <- named do
        {metric,
         %__MODULE__{
           name: metric.name,
           alias: metric.alias,
           datatype: metric.datatype,
           unit: unit(metric),
           transient: metric.is_transient,
           instance: chain(metric.name, instance_top, instances),
           schema: chain(metric.name, schema_top, schemas),
           hierarchy: hierarchy
         }}
      end

    {pairs, length(nameless)}
  end

  @doc """
  Index a birth's metadata for `lookup/2`, by alias and by name. As in
  `SparkplugB.Host`, a later metric replaces an earlier one with the
  same alias or name.
  """
  @spec index([{Metric.t(), t()}]) :: index()
  def index(pairs) do
    %{
      by_alias: for({_metric, %{alias: a} = meta} <- pairs, a != nil, into: %{}, do: {a, meta}),
      by_name: for({_metric, meta} <- pairs, into: %{}, do: {meta.name, meta})
    }
  end

  @doc """
  The metadata for a DATA metric that `SparkplugB.Host` resolved: by
  alias if it has one, otherwise by name, as Host resolves it. `nil` for
  a metric whose birth metric had no name.
  """
  @spec lookup(index(), Metric.t()) :: t() | nil
  def lookup(index, %Metric{alias: a}) when a != nil, do: Map.get(index.by_alias, a)
  def lookup(index, %Metric{name: name}), do: Map.get(index.by_name, name)

  defp uuids(@factory_plus, metrics, suffix) do
    Enum.reduce(metrics, {nil, %{}}, fn %Metric{name: name, value: value}, {top, paths} ->
      cond do
        not String.ends_with?(name, suffix) -> {top, paths}
        parent(name) == "" -> {value, paths}
        true -> {top, Map.put(paths, parent(name), value)}
      end
    end)
  end

  defp uuids(_uuid, _metrics, _suffix), do: {nil, %{}}

  # The name without its last segment.
  defp parent(name), do: name |> String.split("/") |> Enum.drop(-1) |> Enum.join("/")

  # The paths that apply to a name are all its ancestors, so sorting
  # them by length puts them outermost first.
  defp chain(name, top, paths) do
    full =
      paths
      |> Enum.filter(fn {path, _value} -> applies?(path, name) end)
      |> Enum.sort_by(fn {path, _value} -> byte_size(path) end)
      |> Enum.map(fn {_path, value} -> value end)

    %{top: top, bottom: List.last(full, ""), full: full, uses: uses(top, full)}
  end

  defp applies?(path, name), do: name == path or String.starts_with?(name, path <> "/")

  defp uses(top, full) do
    if Enum.all?([top | full], &(is_binary(&1) or is_nil(&1))),
      do: (top || "null") <> ":" <> Enum.map_join(full, ":", &(&1 || "")),
      else: nil
  end

  defp unit(%Metric{properties: %{"engUnit" => %Property{value: value}}}), do: value
  defp unit(_metric), do: nil
end
