# Optional source integration tests. Configure the engine with
# -DCW_ENGINE_ONLY=ON -DCW_PROJECT_DIR=$PWD/tests/explore.
set(GAMES_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/../../.." CACHE PATH "Parent of the four game repositories")
add_subdirectory("${GAMES_ROOT}/cartwheel-examples/games/spout" games/spout)
add_subdirectory("${GAMES_ROOT}/more-cartwheel-examples/games/tuxracer" games/tuxracer)
add_subdirectory("${GAMES_ROOT}/even-more-cartwheel-examples/games/jewels" games/jewels)
include("${GAMES_ROOT}/cartwheel-boardgames/games/common/boardkit/boardkit.cmake")
add_subdirectory("${GAMES_ROOT}/cartwheel-boardgames/games/lampline" games/lampline)
if(EXISTS "${GAMES_ROOT}/cartwheel-examples-4/games/groundswell/CMakeLists.txt")
  add_subdirectory("${GAMES_ROOT}/cartwheel-examples-4/games/groundswell" games/groundswell)
endif()
if(EXISTS "${GAMES_ROOT}/more-cartwheel-examples/games/fighter/CMakeLists.txt")
  add_subdirectory("${GAMES_ROOT}/more-cartwheel-examples/games/fighter" games/fighter)
endif()
