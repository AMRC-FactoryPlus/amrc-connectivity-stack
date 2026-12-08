# ACS Service Client
# Tests for the MQTT connection that need no broker
# Copyright 2026 University of Sheffield

defmodule FPlus.MQTTTest do
  use ExUnit.Case, async: true

  import ExUnit.CaptureLog

  alias FPlus.Credentials
  alias FPlus.MQTT

  # No login happens, so no connection is ever attempted.
  @moduletag :capture_log

  setup do
    n = System.unique_integer([:positive])
    credentials = :"credentials_#{n}"
    name = :"mqtt_#{n}"

    start_supervised!(
      {Credentials,
       name: credentials,
       principal: "sv1test@TEST-#{n}.INVALID",
       password: "not-a-real-password",
       kdc: [{"127.0.0.1", 9}]}
    )

    start_supervised!(
      {MQTT, name: name, credentials: credentials, url: "mqtt://broker.test.invalid:1883"}
    )

    %{name: name, connection: Module.concat(name, "Connection")}
  end

  # What emqtt sends its owner for an incoming message.
  defp incoming(connection, topic, payload) do
    send(connection, {:publish, %{topic: topic, payload: payload, properties: %{}}})
  end

  test "starts disconnected, without waiting", %{name: name} do
    assert %{connected: false, connected_at: nil, subscriptions: []} = MQTT.status(name)
  end

  test "publishing while disconnected is an error", %{name: name} do
    assert MQTT.publish(name, "test/topic", "payload") == {:error, :not_connected}
  end

  test "a subscription made while disconnected is kept for the connect", %{name: name} do
    {time, result} = :timer.tc(fn -> MQTT.subscribe(name, "spBv1.0/#") end)

    assert result == :ok
    assert time < 500_000
    assert %{subscriptions: ["spBv1.0/#"]} = MQTT.status(name)
  end

  test "an invalid filter is an argument error", %{name: name} do
    assert_raise ArgumentError, fn -> MQTT.subscribe(name, "spBv1.0/#/DDATA") end
  end

  test "without a URL or an HTTP client to find one, the connection stops" do
    Process.flag(:trap_exit, true)
    assert {:error, _reason} = MQTT.start_link(name: :no_broker, credentials: :none)
  end

  test "a broker URL that isn't mqtt:// stops the connection" do
    Process.flag(:trap_exit, true)

    assert {:error, _reason} =
             MQTT.start_link(name: :bad_url, credentials: :none, url: "http://broker:1883")
  end

  describe "delivery" do
    test "goes to each subscriber of a matching filter", %{name: name, connection: connection} do
      :ok = MQTT.subscribe(name, "spBv1.0/+/DDATA/#")
      incoming(connection, "spBv1.0/Site_1/DDATA/Edge_1/Pump_3", "payload")

      assert_receive {:fplus_mqtt, "spBv1.0/Site_1/DDATA/Edge_1/Pump_3", "payload", %{}}
    end

    test "skips subscribers whose filters don't match", %{name: name, connection: connection} do
      :ok = MQTT.subscribe(name, "spBv1.0/+/NDATA/+")
      incoming(connection, "spBv1.0/Site_1/DDATA/Edge_1/Pump_3", "payload")

      refute_receive {:fplus_mqtt, _topic, _payload, _properties}, 100
    end

    test "happens once for overlapping filters", %{name: name, connection: connection} do
      :ok = MQTT.subscribe(name, "spBv1.0/#")
      :ok = MQTT.subscribe(name, "spBv1.0/+/DDATA/#")
      incoming(connection, "spBv1.0/Site_1/DDATA/Edge_1/Pump_3", "payload")

      assert_receive {:fplus_mqtt, _topic, "payload", _properties}
      refute_receive {:fplus_mqtt, _topic, _payload, _properties}, 100
    end

    test "stops when the subscriber exits", %{name: name, connection: connection} do
      test = self()

      subscriber =
        spawn(fn ->
          :ok = MQTT.subscribe(name, "spBv1.0/#")
          send(test, :subscribed)

          receive do
            message -> send(test, {:subscriber_got, message})
          end
        end)

      assert_receive :subscribed
      ref = Process.monitor(subscriber)
      Process.exit(subscriber, :kill)
      assert_receive {:DOWN, ^ref, :process, ^subscriber, :killed}

      # The registry drops the entry when the subscriber exits.
      wait_until(fn -> Registry.lookup(Module.concat(name, "Registry"), "spBv1.0/#") == [] end)
      incoming(connection, "spBv1.0/Site_1/DDATA/Edge_1/Pump_3", "payload")

      refute_receive {:subscriber_got, _message}, 100
    end
  end

  describe "when the client exits during a call" do
    test "publishing is an error, and the connection carries on",
         %{name: name, connection: connection} do
      pid = Process.whereis(connection)
      connect_to_closing_client(connection)

      assert MQTT.publish(name, "test/topic", "payload") == {:error, :not_connected}
      assert Process.whereis(connection) == pid
      assert %{connected: false} = MQTT.status(name)
    end

    test "a subscription is kept for the reconnect", %{name: name, connection: connection} do
      pid = Process.whereis(connection)
      connect_to_closing_client(connection)

      assert MQTT.subscribe(name, "spBv1.0/#") == :ok
      assert Process.whereis(connection) == pid
      assert %{connected: false, subscriptions: ["spBv1.0/#"]} = MQTT.status(name)
    end

    test "publishing to a client that has already exited is an error",
         %{name: name, connection: connection} do
      :sys.replace_state(connection, fn state ->
        %{state | client: spawn(fn -> :ok end), connected_at: DateTime.utc_now()}
      end)

      assert MQTT.publish(name, "test/topic", "payload") == {:error, :not_connected}
      assert %{connected: false} = MQTT.status(name)
    end
  end

  test "reconnects back off from 1 second to at most 5", %{connection: connection} do
    {_result, log} =
      with_log(fn ->
        for _attempt <- 1..6 do
          client = spawn(fn -> Process.sleep(:infinity) end)
          :sys.replace_state(connection, &%{&1 | client: client})
          send(connection, {:EXIT, client, {:shutdown, :tcp_closed}})
          # A call returns once the connection has handled the exit.
          :sys.get_state(connection)
          Process.exit(client, :kill)
        end
      end)

    waits =
      ~r/retrying in (\d+) ms/
      |> Regex.scan(log, capture: :all_but_first)
      |> Enum.map(fn [ms] -> String.to_integer(ms) end)

    assert waits == [1000, 2000, 4000, 5000, 5000, 5000]
  end

  # Make the connection look connected to a client that exits on its next
  # message, as emqtt does when the broker closes the socket. The function
  # runs in the connection process, so the client is linked to it, as
  # emqtt is.
  defp connect_to_closing_client(connection) do
    :sys.replace_state(connection, fn state ->
      client =
        spawn_link(fn ->
          receive do
            _request -> exit({:shutdown, :tcp_closed})
          end
        end)

      %{state | client: client, connected_at: DateTime.utc_now()}
    end)
  end

  defp wait_until(fun, tries \\ 50) do
    cond do
      fun.() -> :ok
      tries == 0 -> flunk("timed out waiting")
      true -> Process.sleep(10) && wait_until(fun, tries - 1)
    end
  end
end
