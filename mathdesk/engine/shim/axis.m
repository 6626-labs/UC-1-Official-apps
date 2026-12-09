## axis ([xlo xhi ylo yhi]), axis equal, axis auto, axis tight.
function axis (v)
  if (ischar (v))
    __mdfig__ ("set", "equal", strcmpi (v, "equal") || strcmpi (v, "square"));
    if (any (strcmpi (v, {"auto", "tight", "normal"})))
      __mdfig__ ("set", "xlim", []);
      __mdfig__ ("set", "ylim", []);
    endif
  elseif (numel (v) >= 4)
    __mdfig__ ("set", "xlim", v(1:2));
    __mdfig__ ("set", "ylim", v(3:4));
  else
    print_usage ();
  endif
  __mdfig__ ("emit");
endfunction
