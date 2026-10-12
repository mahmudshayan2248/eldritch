%% OTP process host for the SAME compiled Gleam organism.
%% The BEAM runtime supervises this service; all decisions stay in Gleam.
-module(eldritch_heart).
-behaviour(gen_server).

-export([start_link/0, status/0]).
-export([init/1, handle_call/3, handle_cast/2, handle_info/2,
         terminate/2, code_change/3]).

start_link() ->
    gen_server:start_link({local, ?MODULE}, ?MODULE, [], []).

status() ->
    gen_server:call(?MODULE, status, 3000).

init([]) ->
    State = eldritch_native:birth(<<"eldritch-beam">>),
    schedule(),
    {ok, State}.

handle_call(status, _From, State) ->
    {reply, eldritch_native:status_line(State), State};
handle_call(_Unknown, _From, State) ->
    {reply, {error, unsupported}, State}.

handle_cast(_Message, State) ->
    {noreply, State}.

handle_info(pulse, State) ->
    New = eldritch_native:apply_event(State, <<"heartbeat">>, 1),
    schedule(),
    {noreply, New};
handle_info(_Other, State) ->
    {noreply, State}.

terminate(_Reason, _State) ->
    ok.

code_change(_OldVersion, State, _Extra) ->
    {ok, State}.

schedule() ->
    erlang:send_after(1000, self(), pulse).
