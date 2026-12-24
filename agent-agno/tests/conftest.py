import os

# LiteLLM's model list as it ships in the locked release, not whatever its repository holds this
# minute: LiteLLM fetches the newest list from GitHub when it is first imported, so a test would
# read the network and pass or fail by the day it ran. A deployment that can't reach GitHub runs on
# this list too. Set before any test imports LiteLLM.
os.environ["LITELLM_LOCAL_MODEL_COST_MAP"] = "True"
