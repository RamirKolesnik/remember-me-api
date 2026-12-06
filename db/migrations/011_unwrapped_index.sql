-- Open walls ask for gifts unwrapped since their last look, so the gift box
-- turns into the recipient's photo without a reload.
create index frames_unwrapped_at on frames (unwrapped_at) where gift_state = 'unwrapped';
