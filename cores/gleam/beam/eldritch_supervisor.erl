%% One-for-one supervision demonstrator, designed to grow into an OTP tree.
-module(eldritch_supervisor).
-behaviour(supervisor).

-export([start_link/0, init/1]).

start_link() ->
    supervisor:start_link({local, ?MODULE}, ?MODULE, []).

init([]) ->
    Heart = #{
        id => eldritch_heart,
        start => {eldritch_heart, start_link, []},
        restart => permanent,
        shutdown => 5000,
        type => worker,
        modules => [eldritch_heart]
    },
    {ok, {#{strategy => one_for_one, intensity => 5, period => 60}, [Heart]}}.
